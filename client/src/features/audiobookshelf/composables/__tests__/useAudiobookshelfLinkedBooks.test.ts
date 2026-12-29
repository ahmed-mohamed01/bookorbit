import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AudiobookshelfBookState,
  AudiobookshelfBookStateBucket,
  AudiobookshelfBookStatePage,
  AudiobookshelfCleanupResult,
  AudiobookshelfSettings,
} from '@bookorbit/types'

vi.mock('../../api/audiobookshelf.api', () => ({
  fetchAudiobookshelfBookStates:
    vi.fn<(bucket: AudiobookshelfBookStateBucket, page: number, pageSize: number, q?: string) => Promise<AudiobookshelfBookStatePage>>(),
  confirmAudiobookshelfMatch: vi.fn<() => Promise<AudiobookshelfBookState>>(),
  linkAudiobookshelfBook: vi.fn<() => Promise<AudiobookshelfBookState>>(),
  unlinkAudiobookshelfBook: vi.fn<() => Promise<AudiobookshelfBookState>>(),
  updateAudiobookshelfBookExclusion: vi.fn<() => Promise<AudiobookshelfBookState>>(),
  syncAudiobookshelfBook: vi.fn<() => Promise<AudiobookshelfBookState>>(),
  rescanAudiobookshelfMatches: vi.fn<() => Promise<{ queued: number }>>(),
  cleanupAudiobookshelfStaleEntries: vi.fn<(payload?: { includeManuallyUnlinked?: boolean }) => Promise<AudiobookshelfCleanupResult>>(),
}))

const mockFetchSettings = vi.hoisted(() => vi.fn<(options?: { force?: boolean }) => Promise<void>>())

vi.mock('../useAudiobookshelfSettings', () => ({
  useAudiobookshelfSettings: () => ({ fetchSettings: mockFetchSettings }),
}))

import {
  cleanupAudiobookshelfStaleEntries,
  confirmAudiobookshelfMatch,
  fetchAudiobookshelfBookStates,
  linkAudiobookshelfBook,
  rescanAudiobookshelfMatches,
  syncAudiobookshelfBook,
  unlinkAudiobookshelfBook,
  updateAudiobookshelfBookExclusion,
} from '../../api/audiobookshelf.api'

const mockFetchBookStates = vi.mocked(fetchAudiobookshelfBookStates)
const mockConfirm = vi.mocked(confirmAudiobookshelfMatch)
const mockLink = vi.mocked(linkAudiobookshelfBook)
const mockUnlink = vi.mocked(unlinkAudiobookshelfBook)
const mockSetExcluded = vi.mocked(updateAudiobookshelfBookExclusion)
const mockRescan = vi.mocked(rescanAudiobookshelfMatches)
const mockCleanupStale = vi.mocked(cleanupAudiobookshelfStaleEntries)

function page(total = 0): AudiobookshelfBookStatePage {
  return { items: [], total, page: 0, pageSize: 20 }
}

function item(overrides: Partial<AudiobookshelfBookState> = {}): AudiobookshelfBookState {
  return {
    absLibraryItemId: 'li-1',
    absTitle: 'ABS Title',
    absAuthorName: 'ABS Author',
    absSeriesName: null,
    absLibraryName: null,
    absPath: null,
    bookId: null,
    bookTitle: null,
    bookAuthorName: null,
    bookSeriesName: null,
    bookLibraryName: null,
    bookFolderPath: null,
    matchMethod: null,
    matchConfidence: null,
    needsReview: false,
    matchError: null,
    syncExcluded: false,
    syncOn: true,
    syncError: null,
    lastSyncedAt: null,
    ...overrides,
  }
}

async function loadComposable() {
  const { useAudiobookshelfLinkedBooks } = await import('../useAudiobookshelfLinkedBooks')
  return useAudiobookshelfLinkedBooks()
}

describe('useAudiobookshelfLinkedBooks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockFetchBookStates.mockResolvedValue(page())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loadAllBuckets loads the three buckets in parallel', async () => {
    mockFetchBookStates.mockImplementation((bucket) => Promise.resolve(page(bucket === 'linked' ? 5 : 0)))
    const c = await loadComposable()

    await c.loadAllBuckets()

    const buckets = mockFetchBookStates.mock.calls.map((call) => call[0]).sort()
    expect(buckets).toEqual(['linked', 'needs-review', 'unmatched'])
    expect(mockFetchBookStates).toHaveBeenCalledTimes(3)
    expect(c.pages.linked.total).toBe(5)
    expect(c.loading.value).toBe(false)
  })

  it('records a per-bucket error without wiping the other buckets', async () => {
    mockFetchBookStates.mockImplementation((bucket) => {
      if (bucket === 'unmatched') return Promise.reject(new Error('boom'))
      return Promise.resolve(page())
    })
    const c = await loadComposable()

    await c.loadAllBuckets()

    expect(c.bucketErrors.unmatched).toBe('boom')
    expect(c.bucketErrors.linked).toBeNull()
  })

  it('runAction returns false and sets error when the action rejects', async () => {
    mockLink.mockRejectedValue(new Error('Cannot link'))
    const c = await loadComposable()

    const ok = await c.linkBook('li-1', 42)

    expect(ok).toBe(false)
    expect(mockFetchSettings).toHaveBeenCalledExactlyOnceWith({ force: true })
    expect(c.error.value).toBe('Cannot link')
    expect(mockFetchBookStates).not.toHaveBeenCalled()
  })

  it('confirm moves the item from needs-review into linked and adjusts both bucket totals, without a full reload', async () => {
    const needsReviewItem = item({ absLibraryItemId: 'li-1', needsReview: true, bookId: 42 })
    mockFetchBookStates.mockImplementation((bucket) =>
      Promise.resolve(bucket === 'needs-review' ? { items: [needsReviewItem], total: 1, page: 0, pageSize: 20 } : page()),
    )
    const c = await loadComposable()
    await c.loadAllBuckets()
    mockFetchBookStates.mockClear()

    const confirmed = item({ absLibraryItemId: 'li-1', needsReview: false, bookId: 42, bookTitle: 'Confirmed Book' })
    mockConfirm.mockResolvedValue(confirmed)

    const ok = await c.confirmMatch('li-1')

    expect(ok).toBe(true)
    expect(mockFetchBookStates).not.toHaveBeenCalled()
    expect(c.pages['needs-review'].items).toEqual([])
    expect(c.pages['needs-review'].total).toBe(0)
    expect(c.pages.linked.items).toEqual([confirmed])
    expect(c.pages.linked.total).toBe(1)
    expect(c.actionId.value).toBeNull()
  })

  it('link moves the item from unmatched into linked and adjusts both bucket totals', async () => {
    const unmatchedItem = item({ absLibraryItemId: 'li-1' })
    mockFetchBookStates.mockImplementation((bucket) =>
      Promise.resolve(bucket === 'unmatched' ? { items: [unmatchedItem], total: 1, page: 0, pageSize: 20 } : page()),
    )
    const c = await loadComposable()
    await c.loadAllBuckets()
    mockFetchBookStates.mockClear()

    const linked = item({ absLibraryItemId: 'li-1', bookId: 42, bookTitle: 'Linked Book', matchMethod: 'manual' })
    mockLink.mockResolvedValue(linked)

    const ok = await c.linkBook('li-1', 42)

    expect(ok).toBe(true)
    expect(mockFetchBookStates).not.toHaveBeenCalled()
    expect(c.pages.unmatched.items).toEqual([])
    expect(c.pages.unmatched.total).toBe(0)
    expect(c.pages.linked.items).toEqual([linked])
    expect(c.pages.linked.total).toBe(1)
  })

  it('unlink moves the item from linked into unmatched and adjusts both bucket totals', async () => {
    const linkedItem = item({ absLibraryItemId: 'li-1', bookId: 42, bookTitle: 'Linked Book' })
    mockFetchBookStates.mockImplementation((bucket) =>
      Promise.resolve(bucket === 'linked' ? { items: [linkedItem], total: 1, page: 0, pageSize: 20 } : page()),
    )
    const c = await loadComposable()
    await c.loadAllBuckets()
    mockFetchBookStates.mockClear()

    const unlinked = item({ absLibraryItemId: 'li-1', bookId: null })
    mockUnlink.mockResolvedValue(unlinked)

    const ok = await c.unlinkBook('li-1')

    expect(ok).toBe(true)
    expect(mockFetchBookStates).not.toHaveBeenCalled()
    expect(c.pages.linked.items).toEqual([])
    expect(c.pages.linked.total).toBe(0)
    expect(c.pages.unmatched.items).toEqual([unlinked])
    expect(c.pages.unmatched.total).toBe(1)
  })

  it('toggling exclusion updates the item in place without moving buckets or reloading', async () => {
    const linkedItem = item({ absLibraryItemId: 'li-1', bookId: 42, syncExcluded: false })
    mockFetchBookStates.mockImplementation((bucket) =>
      Promise.resolve(bucket === 'linked' ? { items: [linkedItem], total: 1, page: 0, pageSize: 20 } : page()),
    )
    const c = await loadComposable()
    await c.loadAllBuckets()
    mockFetchBookStates.mockClear()

    const excluded = item({ absLibraryItemId: 'li-1', bookId: 42, syncExcluded: true })
    mockSetExcluded.mockResolvedValue(excluded)

    const ok = await c.setExcluded('li-1', true)

    expect(ok).toBe(true)
    expect(mockFetchBookStates).not.toHaveBeenCalled()
    expect(c.pages.linked.items).toEqual([excluded])
    expect(c.pages.linked.total).toBe(1)
  })

  it('setSearchQuery resets every bucket to page 0 and threads the query through', async () => {
    const c = await loadComposable()
    await c.loadAllBuckets()
    mockFetchBookStates.mockClear()

    await c.setSearchQuery('dune')

    expect(mockFetchBookStates).toHaveBeenCalledTimes(3)
    for (const call of mockFetchBookStates.mock.calls) {
      expect(call[1]).toBe(0)
      expect(call[3]).toBe('dune')
    }
  })

  it('carries the active search query into a later pagination request', async () => {
    const c = await loadComposable()
    await c.setSearchQuery('dune')
    mockFetchBookStates.mockClear()

    await c.loadBucket('linked', 1)

    expect(mockFetchBookStates).toHaveBeenCalledWith('linked', 1, 20, 'dune')
  })

  it('rescan toggles the rescanning flag, refreshes the settings and reloads buckets', async () => {
    mockRescan.mockResolvedValue({ queued: 2 })
    const c = await loadComposable()

    const ok = await c.rescan()

    expect(ok).toBe(true)
    expect(c.rescanning.value).toBe(false)
    // The settings carry the recalculated staleCount behind the cleanup indicator.
    expect(mockFetchSettings).toHaveBeenCalledTimes(1)
    expect(mockFetchSettings).toHaveBeenCalledWith({ force: true })
    expect(mockFetchBookStates).toHaveBeenCalledTimes(3)
  })

  it('rescan reports a failure without refreshing the settings or the buckets', async () => {
    mockRescan.mockRejectedValue(new Error('An Audiobookshelf inventory walk is already running'))
    const c = await loadComposable()

    const ok = await c.rescan()

    expect(ok).toBe(false)
    expect(c.error.value).toBe('An Audiobookshelf inventory walk is already running')
    expect(mockFetchSettings).not.toHaveBeenCalled()
    expect(mockFetchBookStates).not.toHaveBeenCalled()
  })

  it('cleanupStale posts the cleanup with an empty payload by default, reloads all three buckets and returns the counts', async () => {
    const cleanup: AudiobookshelfCleanupResult = { removed: 4988, staleLinked: 3, staleExcluded: 1, staleManuallyUnlinked: 0, seenItems: 120 }
    mockCleanupStale.mockResolvedValue(cleanup)
    const c = await loadComposable()

    const result = await c.cleanupStale()

    expect(mockCleanupStale).toHaveBeenCalledTimes(1)
    expect(mockCleanupStale).toHaveBeenCalledWith({})
    expect(result).toEqual(cleanup)
    expect(c.cleaningUp.value).toBe(false)
    expect(mockFetchBookStates).toHaveBeenCalledTimes(3)
    const buckets = mockFetchBookStates.mock.calls.map((call) => call[0]).sort()
    expect(buckets).toEqual(['linked', 'needs-review', 'unmatched'])
  })

  it('cleanupStale forwards the includeManuallyUnlinked flag to the API call', async () => {
    const cleanup: AudiobookshelfCleanupResult = { removed: 10, staleLinked: 0, staleExcluded: 0, staleManuallyUnlinked: 4, seenItems: 50 }
    mockCleanupStale.mockResolvedValue(cleanup)
    const c = await loadComposable()

    await c.cleanupStale({ includeManuallyUnlinked: true })

    expect(mockCleanupStale).toHaveBeenCalledWith({ includeManuallyUnlinked: true })
  })

  it('cleanupStale returns null and records its own error without reloading when the request fails', async () => {
    mockCleanupStale.mockRejectedValue(new Error('Refusing to clean against an empty inventory'))
    const c = await loadComposable()

    const result = await c.cleanupStale()

    expect(result).toBeNull()
    expect(c.cleanupError.value).toBe('Refusing to clean against an empty inventory')
    expect(c.cleaningUp.value).toBe(false)
    expect(mockFetchBookStates).not.toHaveBeenCalled()
  })

  it('cleanupStale leaves the linked-books error banner alone when it fails', async () => {
    mockCleanupStale.mockRejectedValue(new Error('Refusing to clean against an empty inventory'))
    const c = await loadComposable()
    c.error.value = 'Failed to update Audiobookshelf book'

    await c.cleanupStale()

    expect(c.error.value).toBe('Failed to update Audiobookshelf book')
    expect(c.cleanupError.value).toBe('Refusing to clean against an empty inventory')
  })

  it('drops a stale bucket response when a newer request for the same bucket resolves first', async () => {
    const resolvers: Array<(value: AudiobookshelfBookStatePage) => void> = []
    mockFetchBookStates.mockImplementation(() => new Promise<AudiobookshelfBookStatePage>((resolve) => resolvers.push(resolve)))
    const c = await loadComposable()

    const first = c.loadBucket('linked')
    const second = c.loadBucket('linked')

    resolvers[1]!({ items: [], total: 99, page: 0, pageSize: 20 })
    resolvers[0]!({ items: [], total: 1, page: 0, pageSize: 20 })
    await Promise.all([first, second])

    expect(c.pages.linked.total).toBe(99)
  })

  describe('when only chosen books sync', () => {
    beforeEach(async () => {
      const { audiobookshelfSettings } = await import('../../api/cached-settings')
      audiobookshelfSettings.value = { enabled: false } as AudiobookshelfSettings
    })

    it('loads the turned-on list too', async () => {
      const c = await loadComposable()
      await c.loadAllBuckets()
      expect(mockFetchBookStates.mock.calls.map(([bucket]) => bucket).sort()).toEqual(['linked', 'needs-review', 'selected', 'unmatched'])
    })

    it('reads the turned-on list and its count again after a book is switched', async () => {
      const book = item({ bookId: 5, syncOn: false })
      mockFetchBookStates.mockImplementation((bucket) => Promise.resolve(bucket === 'linked' ? { ...page(1), items: [book] } : page()))
      mockSetExcluded.mockResolvedValue({ ...book, syncOn: true })
      const c = await loadComposable()
      await c.loadAllBuckets()
      mockFetchBookStates.mockClear()
      mockFetchBookStates.mockResolvedValue({ ...page(1), items: [{ ...book, syncOn: true }] })

      await expect(c.setExcluded('li-1', false)).resolves.toBe(true)

      expect(c.pages.linked.items[0]?.syncOn).toBe(true)
      expect(c.pages.selected.total).toBe(1)
      expect(mockFetchSettings).toHaveBeenCalledWith({ force: true })
    })
  })

  it('syncs one book and shows what the server answers', async () => {
    const book = item({ bookId: 5 })
    mockFetchBookStates.mockImplementation((bucket) => Promise.resolve(bucket === 'linked' ? { ...page(1), items: [book] } : page()))
    vi.mocked(syncAudiobookshelfBook).mockResolvedValue({ ...book, lastSyncedAt: '2026-12-27T10:00:00.000Z' })
    const c = await loadComposable()
    await c.loadAllBuckets()

    await expect(c.syncBook('li-1')).resolves.toMatchObject({ lastSyncedAt: '2026-12-27T10:00:00.000Z' })

    expect(syncAudiobookshelfBook).toHaveBeenCalledWith('li-1')
    expect(c.pages.linked.items[0]?.lastSyncedAt).toBe('2026-12-27T10:00:00.000Z')
  })

  it.each([
    { tokenRejected: true, syncError: null },
    { tokenRejected: false, syncError: 'Token refused' },
  ])('refreshes the token status after a sync with %j', async ({ tokenRejected, syncError }) => {
    const { audiobookshelfSettings } = await import('../../api/cached-settings')
    audiobookshelfSettings.value = { enabled: true, tokenRejected } as AudiobookshelfSettings
    const book = item({ bookId: 5 })
    mockFetchBookStates.mockImplementation((bucket) => Promise.resolve(bucket === 'linked' ? { ...page(1), items: [book] } : page()))
    vi.mocked(syncAudiobookshelfBook).mockResolvedValue({ ...book, syncError })
    const c = await loadComposable()
    await c.loadAllBuckets()

    await expect(c.syncBook('li-1')).resolves.toMatchObject({ syncError })
    expect(c.pages.linked.items[0]?.syncError).toBe(syncError)
    expect(mockFetchSettings).toHaveBeenCalledExactlyOnceWith({ force: true })
  })

  it('clears the search and buckets on session reset and ignores old page and action responses', async () => {
    const { clearSessionState } = await import('@/lib/session-reset')
    const c = await loadComposable()
    const book = item({ bookId: 5 })
    mockFetchBookStates.mockResolvedValue({ ...page(1), items: [book] })
    await c.setSearchQuery('old account')

    let finishPage!: (result: AudiobookshelfBookStatePage) => void
    let finishAction!: (result: AudiobookshelfBookState) => void
    mockFetchBookStates.mockReturnValueOnce(new Promise((resolve) => (finishPage = resolve)))
    mockLink.mockReturnValueOnce(new Promise((resolve) => (finishAction = resolve)))
    const pendingPage = c.loadBucket('linked', 1)
    const pendingAction = c.linkBook('li-1', 5)
    clearSessionState()
    finishPage({ ...page(1), page: 1 })
    finishAction(book)

    await pendingPage
    await expect(pendingAction).resolves.toBe(false)
    expect(c.pages.linked).toEqual(page())
    expect(c.searchQuery.value).toBe('')
    expect(c.actionId.value).toBeNull()
    expect(c.loading.value).toBe(false)
    expect(c.error.value).toBeNull()
    expect(mockFetchBookStates).toHaveBeenCalledTimes(4)
    expect(mockFetchSettings).not.toHaveBeenCalled()
  })
})
