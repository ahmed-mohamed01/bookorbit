import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type { ForkStoryRecap, StoryGuideStatus } from '@bookorbit/types'
import type { StoryGuideStatusFetch } from '@/features/story-guide/api/story-guide.api'
import { guideFixture } from '../lib/story-guide.test-fixture'
import { useReaderStoryGuide } from './useReaderStoryGuide'

const calls = vi.hoisted(() => [] as string[])
const getStoryGuideStatus = vi.hoisted(() => vi.fn<typeof import('@/features/story-guide/api/story-guide.api').getStoryGuideStatus>())
const fetchStoryGuide = vi.hoisted(() => vi.fn<typeof import('../api/story-guide-content.api').fetchStoryGuide>())
const fetchStoryRecap = vi.hoisted(() => vi.fn<typeof import('../api/story-guide-content.api').fetchStoryRecap>())

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/features/story-guide/api/story-guide.api', () => ({ getStoryGuideStatus }))
vi.mock('../api/story-guide-content.api', () => ({ fetchStoryGuide, fetchStoryRecap }))

function status(over: Partial<StoryGuideStatus> = {}): StoryGuideStatus {
  return {
    fileId: 7,
    textKey: 'key',
    canManage: false,
    build: {},
    guide: { builtAt: '2026-11-25T00:00:00Z' },
    job: null,
    ...over,
  } as StoryGuideStatus
}

const emptyRecap: ForkStoryRecap = { state: 'no-position', cut: null, previously: [], stop: { state: 'skipped' } }

function setup(saveProgress: () => unknown = () => undefined) {
  const scope = effectScope()
  const reader = scope.run(() => useReaderStoryGuide(() => 1, saveProgress))!
  return { scope, reader }
}

async function loaded(reader: ReturnType<typeof setup>['reader']) {
  await vi.waitFor(() => expect(reader.status.value).not.toBeNull())
}

describe('useReaderStoryGuide', () => {
  beforeEach(() => {
    calls.length = 0
    vi.resetAllMocks()
    getStoryGuideStatus.mockResolvedValue({ kind: 'fresh', status: status(), etag: null })
    fetchStoryGuide.mockResolvedValue(guideFixture)
    fetchStoryRecap.mockResolvedValue(emptyRecap)
  })

  it('refresh saves progress before asking for the cut', async () => {
    const { reader } = setup(() => {
      calls.push('save')
      return Promise.resolve()
    })
    fetchStoryRecap.mockImplementation(() => {
      calls.push('recap')
      return Promise.resolve(emptyRecap)
    })
    await loaded(reader)
    await reader.refresh()
    expect(calls).toEqual(['save', 'recap'])
    expect(fetchStoryRecap).toHaveBeenCalledWith(7, false, expect.any(AbortSignal))
  })

  it('fetches the guide once across two refreshes', async () => {
    const { reader } = setup()
    await loaded(reader)
    await reader.refresh()
    await reader.refresh()
    expect(fetchStoryGuide).toHaveBeenCalledTimes(1)
    expect(fetchStoryRecap).toHaveBeenCalledTimes(2)
  })

  it('is unavailable when the status has no guide', async () => {
    getStoryGuideStatus.mockResolvedValue({ kind: 'fresh', status: status({ guide: null }), etag: null })
    const { reader } = setup()
    await loaded(reader)
    expect(reader.available.value).toBe(false)
  })

  it('is available when the status has a guide and a file', async () => {
    const { reader } = setup()
    await loaded(reader)
    expect(reader.available.value).toBe(true)
  })

  it('a null cut builds a view with nothing ahead', async () => {
    const { reader } = setup()
    await loaded(reader)
    await reader.refresh()
    expect(reader.view.value).not.toBeNull()
    expect(reader.view.value?.entities).toEqual([])
  })

  it('flags a failed refresh and clears it on the next success', async () => {
    const { reader } = setup()
    await loaded(reader)
    fetchStoryRecap.mockRejectedValueOnce(new Error('down'))
    await reader.refresh()
    expect(reader.error.value).toBe(true)
    expect(reader.loading.value).toBe(false)
    await reader.refresh()
    expect(reader.error.value).toBe(false)
  })

  it('aborts the request on dispose without flagging an error', async () => {
    const { scope, reader } = setup()
    await loaded(reader)
    let signal: AbortSignal | undefined
    fetchStoryRecap.mockImplementation((_id: number, _stop: boolean, s: AbortSignal) => {
      signal = s
      return new Promise((_resolve, reject) => s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    })
    const pending = reader.refresh()
    await vi.waitFor(() => expect(signal).toBeDefined())
    scope.stop()
    await pending
    expect(signal?.aborted).toBe(true)
    expect(reader.error.value).toBe(false)
  })

  it('refetches the guide when the status points at another file', async () => {
    const { reader } = setup()
    await loaded(reader)
    await reader.refresh()
    reader.status.value = status({ fileId: 8 })
    await reader.refresh()
    expect(fetchStoryGuide).toHaveBeenCalledTimes(2)
    expect(fetchStoryGuide).toHaveBeenLastCalledWith(8, expect.any(AbortSignal))
  })

  it('loads the view when refresh is called before the status arrives', async () => {
    let resolve!: (value: StoryGuideStatusFetch) => void
    getStoryGuideStatus.mockReturnValue(new Promise((r) => (resolve = r)))
    const { reader } = setup()
    const pending = reader.refresh()
    resolve({ kind: 'fresh', status: status(), etag: null })
    await pending
    expect(reader.view.value).not.toBeNull()
    expect(fetchStoryGuide).toHaveBeenCalledTimes(1)
  })

  it('reloads a status without a guide once before giving up', async () => {
    getStoryGuideStatus
      .mockResolvedValueOnce({ kind: 'fresh', status: status({ guide: null }), etag: null })
      .mockResolvedValueOnce({ kind: 'fresh', status: status(), etag: null })
    const { reader } = setup()
    await loaded(reader)
    await reader.refresh()
    expect(getStoryGuideStatus).toHaveBeenCalledTimes(2)
    expect(reader.view.value).not.toBeNull()
  })

  it('a refresh superseded by a book change does not write the old book', async () => {
    const book = ref(1)
    const scope = effectScope()
    const reader = scope.run(() =>
      useReaderStoryGuide(
        () => book.value,
        () => undefined,
      ),
    )!
    await loaded(reader)
    let release!: (value: ForkStoryRecap) => void
    fetchStoryRecap.mockReturnValueOnce(new Promise((r) => (release = r)))
    getStoryGuideStatus.mockResolvedValue({ kind: 'fresh', status: status({ guide: null }), etag: null })
    const pending = reader.refresh()
    await vi.waitFor(() => expect(release).toBeDefined())
    book.value = 2
    await nextTick()
    release({ ...emptyRecap, cut: { s: 1, placedQuotes: [] } })
    await pending
    expect(reader.view.value).toBeNull()
    expect(reader.loading.value).toBe(false)
    expect(reader.error.value).toBe(false)
  })

  it('a book change while refresh waits for the status skips the old book', async () => {
    const book = ref(1)
    let resolveFirst!: (value: StoryGuideStatusFetch) => void
    let resolveSecond!: (value: StoryGuideStatusFetch) => void
    getStoryGuideStatus.mockReturnValueOnce(new Promise((r) => (resolveFirst = r))).mockReturnValueOnce(new Promise((r) => (resolveSecond = r)))
    const scope = effectScope()
    const reader = scope.run(() =>
      useReaderStoryGuide(
        () => book.value,
        () => undefined,
      ),
    )!
    const pending = reader.refresh()
    book.value = 2
    await nextTick()
    resolveFirst({ kind: 'fresh', status: status(), etag: null })
    await pending
    expect(getStoryGuideStatus).toHaveBeenCalledTimes(2)
    expect(getStoryGuideStatus).toHaveBeenLastCalledWith(2, null, null)
    expect(fetchStoryGuide).not.toHaveBeenCalled()
    resolveSecond({ kind: 'fresh', status: status(), etag: null })
    await loaded(reader)
    expect(reader.status.value?.fileId).toBe(7)
  })

  it('clears the error while a retry loads', async () => {
    const { reader } = setup()
    await loaded(reader)
    fetchStoryRecap.mockRejectedValueOnce(new Error('down'))
    await reader.refresh()
    expect(reader.error.value).toBe(true)
    let release!: (value: ForkStoryRecap) => void
    fetchStoryRecap.mockReturnValueOnce(new Promise((r) => (release = r)))
    const pending = reader.refresh()
    expect(reader.error.value).toBe(false)
    expect(reader.loading.value).toBe(true)
    await vi.waitFor(() => expect(release).toBeDefined())
    release(emptyRecap)
    await pending
    expect(reader.error.value).toBe(false)
  })

  it('exposes the series position once the guide loads', async () => {
    fetchStoryGuide.mockResolvedValue({ ...guideFixture, series: { v: 1, position: 3, index: 'series', role: 'main', prev: null } })
    const { reader } = setup()
    await loaded(reader)
    expect(reader.position.value).toBeUndefined()
    await reader.refresh()
    expect(reader.position.value).toBe(3)
  })

  it('exposes the guide file id from the status', async () => {
    const { reader } = setup()
    expect(reader.guideFileId.value).toBeUndefined()
    await loaded(reader)
    expect(reader.guideFileId.value).toBe(7)
  })
})
