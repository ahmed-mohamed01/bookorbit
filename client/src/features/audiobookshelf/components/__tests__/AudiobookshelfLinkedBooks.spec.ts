import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import type {
  AudiobookshelfBookState,
  AudiobookshelfBookStateBucket,
  AudiobookshelfBookStatePage,
  AudiobookshelfCleanupResult,
} from '@bookorbit/types'
import type { BookSearchOption } from '../../api/audiobookshelf.api'
import AudiobookshelfLinkedBooks from '../AudiobookshelfLinkedBooks.vue'

function emptyPage(): AudiobookshelfBookStatePage {
  return { items: [], total: 0, page: 0, pageSize: 20 }
}

function bookState(overrides: Partial<AudiobookshelfBookState> = {}): AudiobookshelfBookState {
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

function setBucketItems(bucket: AudiobookshelfBookStateBucket, items: AudiobookshelfBookState[]): void {
  pages[bucket] = { items, total: items.length, page: 0, pageSize: 20 }
}

const pages = reactive<Record<AudiobookshelfBookStateBucket, AudiobookshelfBookStatePage>>({
  linked: emptyPage(),
  selected: emptyPage(),
  'needs-review': emptyPage(),
  unmatched: emptyPage(),
})
const bucketLoading = reactive<Record<AudiobookshelfBookStateBucket, boolean>>({
  linked: false,
  selected: false,
  'needs-review': false,
  unmatched: false,
})
const bucketErrors = reactive<Record<AudiobookshelfBookStateBucket, string | null>>({
  linked: null,
  selected: null,
  'needs-review': null,
  unmatched: null,
})
const settings = ref<{ enabled: boolean }>({ enabled: true })
const searchQuery = ref('')
const loading = ref(false)
const rescanning = ref(false)
const cleaningUp = ref(false)
const error = ref<string | null>(null)
const actionId = ref<string | null>(null)

const mocks = vi.hoisted(() => ({
  loadBucket: vi.fn<() => Promise<void>>(),
  loadAllBuckets: vi.fn<() => Promise<void>>(),
  setSearchQuery: vi.fn<() => Promise<void>>(),
  confirmMatch: vi.fn<() => Promise<boolean>>(),
  linkBook: vi.fn<() => Promise<boolean>>(),
  unlinkBook: vi.fn<() => Promise<boolean>>(),
  setExcluded: vi.fn<(id: string, excluded: boolean) => Promise<boolean>>(),
  syncBook: vi.fn<(id: string) => Promise<AudiobookshelfBookState | null>>(),
  rescan: vi.fn<() => Promise<boolean>>(),
  cleanupStale: vi.fn<() => Promise<AudiobookshelfCleanupResult | null>>(),
}))

const toastSuccess = vi.hoisted(() => vi.fn<(message: string) => void>())
const toastError = vi.hoisted(() => vi.fn<(message: string) => void>())

vi.mock('../../composables/useAudiobookshelfLinkedBooks', () => ({
  useAudiobookshelfLinkedBooks: () => ({
    pages,
    searchQuery,
    loading,
    bucketLoading,
    rescanning,
    cleaningUp,
    error,
    bucketErrors,
    actionId,
    ...mocks,
  }),
}))

vi.mock('../../composables/useAudiobookshelfSettings', () => ({ useAudiobookshelfSettings: () => ({ settings }) }))

vi.mock('../../api/audiobookshelf.api', () => ({
  audiobookshelfCoverUrl: (id: string) => `/abs-cover/${id}`,
  searchAudiobookshelfLinkCandidates: vi.fn<(query: string, limit?: number) => Promise<BookSearchOption[]>>(() => Promise.resolve([])),
}))

vi.mock('vue-sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

type Wrapper = ReturnType<typeof mount>

function rescanButton(wrapper: Wrapper) {
  return wrapper.findAll('button').find((button) => /^(Rescan matches|Matching)$/.test(button.text()))!
}

function tabButton(wrapper: Wrapper, label: string) {
  return wrapper.findAll('button').find((button) => button.text().includes(label))!
}

async function mountLinkedBooks() {
  const wrapper = mount(AudiobookshelfLinkedBooks, { global: { stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}

describe('AudiobookshelfLinkedBooks header actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loading.value = false
    rescanning.value = false
    cleaningUp.value = false
    error.value = null
    mocks.loadAllBuckets.mockResolvedValue(undefined)
    mocks.rescan.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // The cleanup affordance now lives next to the sync status line, driven by the stored stale count,
  // so this header offers a rescan only.
  it('no longer renders a cleanup action', async () => {
    const wrapper = await mountLinkedBooks()

    expect(wrapper.find('[data-testid="abs-cleanup-stale"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="abs-cleanup-summary"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Clean up stale')
    expect(mocks.cleanupStale).not.toHaveBeenCalled()
  })

  it('runs a rescan on click and reports it', async () => {
    const wrapper = await mountLinkedBooks()

    await rescanButton(wrapper).trigger('click')
    await flushPromises()

    expect(mocks.rescan).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Matching finished')
  })

  it('surfaces the composable error when the rescan fails', async () => {
    mocks.rescan.mockResolvedValue(false)
    error.value = 'Audiobookshelf sync is not configured'
    const wrapper = await mountLinkedBooks()

    await rescanButton(wrapper).trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('Audiobookshelf sync is not configured')
  })

  it('disables the rescan while a rescan or a cleanup is running', async () => {
    rescanning.value = true
    const wrapper = await mountLinkedBooks()
    expect(rescanButton(wrapper).attributes('disabled')).toBeDefined()

    rescanning.value = false
    cleaningUp.value = true
    await flushPromises()
    expect(rescanButton(wrapper).attributes('disabled')).toBeDefined()

    cleaningUp.value = false
    await flushPromises()
    expect(rescanButton(wrapper).attributes('disabled')).toBeUndefined()
  })
})

describe('AudiobookshelfLinkedBooks item details', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loading.value = false
    rescanning.value = false
    cleaningUp.value = false
    error.value = null
    mocks.loadAllBuckets.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    settings.value = { enabled: true }
    pages.linked = emptyPage()
    pages['needs-review'] = emptyPage()
    pages.unmatched = emptyPage()
  })

  const both = {
    absLibraryName: 'Library A',
    absSeriesName: 'Series One',
    absPath: '/mnt/abs/library-a/series-one/book',
    bookId: 42,
    bookTitle: 'Book Title',
    bookAuthorName: 'Book Author',
    bookLibraryName: 'BookOrbit Library',
    bookSeriesName: 'BO Series',
    bookFolderPath: '/books/library/author/book',
  }

  it('keeps the paths of a matched book behind its details button', async () => {
    setBucketItems('linked', [bookState({ ...both, matchMethod: 'path', matchConfidence: 1 })])
    const wrapper = await mountLinkedBooks()
    expect(wrapper.find('[data-testid="abs-abs-path"]').exists()).toBe(false)

    await wrapper.get('[data-testid="abs-details"]').trigger('click')

    expect(wrapper.get('[data-testid="abs-abs-meta"]').text()).toBe('Library A · Series One')
    expect(wrapper.get('[data-testid="abs-abs-path"]').text()).toBe('/mnt/abs/library-a/series-one/book')
    expect(wrapper.get('[data-testid="abs-book-meta"]').text()).toBe('BookOrbit Library · BO Series')
    expect(wrapper.get('[data-testid="abs-book-path"]').text()).toBe('/books/library/author/book')
    expect(wrapper.get('[data-testid="abs-matched-by"]').text()).toBe('Matched by folder')
  })

  it('shows both sides at once for a match in doubt, and confirms it', async () => {
    mocks.confirmMatch.mockResolvedValue(true)
    setBucketItems('needs-review', [bookState({ ...both, needsReview: true, matchMethod: 'asin', matchConfidence: 0.8 })])
    const wrapper = await mountLinkedBooks()
    await tabButton(wrapper, 'Needs review').trigger('click')

    expect(wrapper.findAll('[data-side]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="abs-book-switch"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="abs-matched-by"]').text()).toBe('Matched by ASIN · 80% sure')
    await wrapper.get('[data-testid="abs-confirm"]').trigger('click')
    expect(mocks.confirmMatch).toHaveBeenCalledWith('li-1')
  })

  it('turns one book on and syncs one book once', async () => {
    mocks.setExcluded.mockResolvedValue(true)
    mocks.syncBook.mockResolvedValue(bookState(both))
    setBucketItems('linked', [bookState({ ...both, syncOn: false })])
    const wrapper = await mountLinkedBooks()

    const toggle = wrapper.get('[data-testid="abs-book-switch"]')
    expect(toggle.attributes('aria-checked')).toBe('false')
    await toggle.trigger('click')
    expect(mocks.setExcluded).toHaveBeenCalledWith('li-1', false)

    await wrapper.get('[data-testid="abs-sync-once"]').trigger('click')
    await flushPromises()
    expect(mocks.syncBook).toHaveBeenCalledWith('li-1')
    expect(toastSuccess).toHaveBeenCalledWith('ABS Title synced')
  })

  it('shows the reason when a one-time sync returns a partial failure', async () => {
    const book = bookState(both)
    setBucketItems('linked', [book])
    mocks.syncBook.mockResolvedValue({ ...book, syncError: 'Position push refused' })
    const wrapper = await mountLinkedBooks()

    await wrapper.get('[data-testid="abs-sync-once"]').trigger('click')
    await flushPromises()
    expect(toastError).toHaveBeenCalledWith('Last sync failed: Position push refused')
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('has a list of the books turned on only while just those sync', async () => {
    const wrapper = await mountLinkedBooks()
    expect(tabButton(wrapper, 'Turned on')).toBeUndefined()

    settings.value = { enabled: false }
    await flushPromises()
    expect(mocks.loadBucket).toHaveBeenCalledWith('selected', 0)
    await tabButton(wrapper, 'Turned on').trigger('click')
    expect(wrapper.text()).toContain('No books turned on yet')

    settings.value = { enabled: true }
    await flushPromises()
    expect(tabButton(wrapper, 'Matched').attributes('aria-selected')).toBe('true')
  })

  it('offers to link an unmatched book and nothing that needs a match', async () => {
    setBucketItems('unmatched', [bookState({ absPath: '/mnt/abs/unmatched' })])
    const wrapper = await mountLinkedBooks()
    await tabButton(wrapper, 'Unmatched').trigger('click')

    expect(wrapper.get('[data-testid="abs-item-path"]').text()).toBe('/mnt/abs/unmatched')
    expect(wrapper.find('[data-testid="abs-book-switch"]').exists()).toBe(false)
    await tabButton(wrapper, 'Link to a book').trigger('click')
    expect(wrapper.find('#book-search-li-1').exists()).toBe(true)
  })
})
