import { effectScope, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscoverItem, DiscoverOpinionsResponse } from '@bookorbit/types'

const mocks = vi.hoisted(() => {
  let current: unknown = null
  return {
    fetch: vi.fn<(...args: unknown[]) => Promise<DiscoverOpinionsResponse | null>>(),
    session: {
      __v_isRef: true,
      get value() {
        return current
      },
      set value(next: unknown) {
        current = next
      },
    },
  }
})

vi.mock('../api/discover', () => ({ fetchDiscoverOpinions: mocks.fetch }))
vi.mock('./discover-session', () => ({
  useDiscoverSession: () => mocks.session,
  isCurrentSession: (current: unknown) => current === mocks.session.value,
}))

import { useDiscoverOpinions } from './useDiscoverOpinions'

function item(workKey: string, title: string, authors: string[]): DiscoverItem {
  return {
    workKey,
    title,
    authors,
    subtitle: null,
    seriesName: null,
    seriesIndex: null,
    coverUrl: null,
    year: null,
    description: null,
    audibleId: null,
    isbn13: null,
    language: null,
    reason: null,
    awards: [],
    ebook: { ownedBookId: null, requestId: null, requestStatus: null },
    audiobook: { ownedBookId: null, requestId: null, requestStatus: null },
  }
}

const book = item('w1', 'The Glass Orchard', ['Ira Vell'])
const other = item('w2', 'A Lantern for the Silt Road', ['Mara Quill'])
const queued: DiscoverOpinionsResponse = { audible: null, critics: [], summary: null, summaryState: 'deferred', hardcover: 'queued' }
const ready: DiscoverOpinionsResponse = { audible: null, critics: [], summary: null, summaryState: 'ready' }

type Session = { opinions: Map<string, unknown>; summarizing: Set<string> }

function session(): Ref<Session> {
  return ref({ opinions: shallowReactive(new Map()), summarizing: shallowReactive(new Set()) }) as Ref<Session>
}

const flush = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve()
}

function open(current: Ref<Session> = session(), read: () => DiscoverItem = () => book) {
  mocks.session.value = current.value
  const scope = effectScope()
  const opinions = scope.run(() => useDiscoverOpinions(read))!
  return { current, scope, opinions }
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.fetch.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useDiscoverOpinions queued re-ask', () => {
  it('asks again after 5 seconds, then after 15, and stops once no longer queued', async () => {
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockResolvedValueOnce({ ...queued, critics: [] })
      .mockResolvedValueOnce(ready)
    const { current, scope, opinions } = open()
    await flush()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(current.value.opinions.get('w1')).toEqual(queued)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch).toHaveBeenLastCalledWith(book, { skipSummary: true })

    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(current.value.opinions.get('w1')).toEqual(ready)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    scope.stop()
    expect(opinions.answer.value).toEqual(ready)
  })

  it('keeps the shown answer when a re-ask fails and asks again after 15 seconds', async () => {
    mocks.fetch.mockResolvedValueOnce(queued).mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(ready)
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(current.value.opinions.get('w1')).toEqual(queued)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(mocks.fetch).toHaveBeenLastCalledWith(book, { skipSummary: true })
    expect(current.value.opinions.get('w1')).toEqual(ready)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    scope.stop()
  })

  it('keeps the shown answer when both re-asks fail and asks no more', async () => {
    mocks.fetch.mockResolvedValueOnce(queued).mockRejectedValue(new Error('down'))
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(current.value.opinions.get('w1')).toEqual(queued)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(current.value.opinions.get('w1')).toEqual(queued)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    scope.stop()
  })

  it('asks nothing once the component is gone, the session replaced or the book changed', async () => {
    mocks.fetch.mockResolvedValue(queued)
    const gone = open()
    await flush()
    gone.scope.stop()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)

    const replaced = open()
    await flush()
    const next = session()
    mocks.session.value = next.value
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    replaced.scope.stop()

    const read = ref(book)
    const changed = open(session(), () => read.value)
    changed.current.value.opinions.set('w2', ready)
    await flush()
    read.value = other
    await flush()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    changed.scope.stop()
  })

  it('asks nothing while a summary is being written', async () => {
    mocks.fetch.mockResolvedValueOnce(queued)
    const { current, scope } = open()
    await flush()
    current.value.summarizing.add('w1')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    current.value.summarizing.delete('w1')
    scope.stop()
  })

  it('stores an answer that arrives after the book changed, so its next open does not stay loading', async () => {
    let answer!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))).mockResolvedValue(ready)
    const read = ref(book)
    const { current, scope } = open(session(), () => read.value)
    await flush()
    expect(current.value.opinions.get('w1')).toBe('loading')
    read.value = other
    await flush()
    answer(ready)
    await flush()
    expect(current.value.opinions.get('w1')).toEqual(ready)
    scope.stop()
  })

  it('asks again when a book is opened on a queued answer left from before', async () => {
    const current = session()
    current.value.opinions.set('w1', queued)
    mocks.fetch.mockResolvedValueOnce(ready)
    const { scope } = open(current)
    await flush()
    expect(mocks.fetch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(current.value.opinions.get('w1')).toEqual(ready)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('keeps an answer another component stored while its re-ask was in flight', async () => {
    let older!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch.mockResolvedValueOnce(queued).mockImplementationOnce(() => new Promise((resolve) => (older = resolve)))
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    const newer = { ...ready, summary: { points: ['New words.'], audibleReviews: 0, criticReviews: 0 }, summaryState: 'ready' as const }
    current.value.opinions.set('w1', newer)
    older(ready)
    await flush()
    expect(current.value.opinions.get('w1')).toBe(newer)
    scope.stop()
  })

  it('stores a summary that arrives after the book changed, since it was paid for', async () => {
    let summarized!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => (summarized = resolve))).mockResolvedValue(ready)
    const read = ref(book)
    const current = session()
    current.value.opinions.set('w1', queued)
    const { scope, opinions } = open(current, () => read.value)
    await flush()
    expect(opinions.answer.value?.summaryState).toBe('deferred')
    opinions.loadSummary()
    await flush()
    read.value = other
    await flush()
    summarized({ ...ready, summary: { points: ['Paid words.'], audibleReviews: 0, criticReviews: 0 }, summaryState: 'ready' })
    await flush()
    expect(current.value.opinions.get('w1')).toMatchObject({ summary: { points: ['Paid words.'] } })
    scope.stop()
  })

  it('keeps one attempt count across a summary, so it asks at most twice', async () => {
    const limited: DiscoverOpinionsResponse = { ...queued, summary: null, summaryState: 'limit' }
    mocks.fetch.mockResolvedValueOnce(queued).mockResolvedValueOnce(queued).mockResolvedValueOnce(limited).mockResolvedValueOnce(queued)
    const { current, scope, opinions } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    opinions.loadSummary()
    await flush()
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(current.value.opinions.get('w1')).toMatchObject({ summaryState: 'limit' })

    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)
    expect(current.value.opinions.get('w1')).toMatchObject({ summaryState: 'limit' })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)
    scope.stop()
  })

  it.each(['limit', 'failed', 'ai_off'] as const)('keeps a shown %s summary when a re-ask says deferred', async (state) => {
    const shown: DiscoverOpinionsResponse = {
      ...queued,
      summary: { points: ['Old words.'], audibleReviews: 0, criticReviews: 0 },
      summaryState: state,
    }
    mocks.fetch.mockImplementation(async (_book, options) => (options ? queued : shown))
    const { current, scope, opinions } = open()
    const active = ref(false)
    const { answer, loadSummary } = opinions
    scope.run(() =>
      watch(
        [() => active.value, () => answer.value?.summaryState],
        ([active, state]) => {
          if (active && state === 'deferred') loadSummary()
        },
        { immediate: true },
      ),
    )
    await flush()
    active.value = true
    await flush()
    expect(current.value.opinions.get('w1')).toMatchObject({ summaryState: state })

    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(current.value.opinions.get('w1')).toMatchObject({ summaryState: state, summary: { points: ['Old words.'] } })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)
    expect(mocks.fetch.mock.calls.filter(([, options]) => !options)).toEqual([[book]])
    scope.stop()
  })

  it('resumes re-asking after a summary fails while a re-ask is in flight', async () => {
    let finishRetry!: (value: DiscoverOpinionsResponse) => void
    let failSummary!: (error: Error) => void
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((resolve) => (finishRetry = resolve)))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (failSummary = reject)))
      .mockResolvedValueOnce(ready)
    const { current, scope, opinions } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)

    opinions.loadSummary()
    await flush()
    expect(mocks.fetch.mock.calls).toEqual([[book, { skipSummary: true }], [book, { skipSummary: true }], [book]])
    finishRetry(ready)
    await flush()
    expect(current.value.opinions.get('w1')).toEqual(queued)

    failSummary(new Error('down'))
    await flush()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)
    expect(mocks.fetch).toHaveBeenLastCalledWith(book, { skipSummary: true })
    expect(current.value.opinions.get('w1')).toEqual(ready)
    scope.stop()
  })

  it('puts off a re-ask that fires while a summary is being written, without using an attempt', async () => {
    mocks.fetch.mockResolvedValue(queued)
    const { current, scope } = open()
    await flush()
    current.value.summarizing.add('w1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    current.value.summarizing.delete('w1')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    scope.stop()
  })

  it('keeps the shown answer when a re-ask answers null for an older server', async () => {
    mocks.fetch.mockResolvedValueOnce(queued).mockResolvedValueOnce(null)
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(current.value.opinions.get('w1')).toEqual(queued)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('never replaces a newer answer, or a summary just written, with an older one', async () => {
    let older!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((resolve) => (older = resolve)))
      .mockResolvedValueOnce({ ...ready, summary: { points: ['New words.'], audibleReviews: 0, criticReviews: 0 }, summaryState: 'ready' })
    const { current, scope, opinions } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    expect(opinions.answer.value?.summaryState).toBe('deferred')
    opinions.loadSummary()
    await flush()
    expect(current.value.opinions.get('w1')).toMatchObject({ summary: { points: ['New words.'] } })

    older({ ...ready, summary: { points: ['Old words.'], audibleReviews: 0, criticReviews: 0 }, summaryState: 'ready' })
    await flush()
    expect(current.value.opinions.get('w1')).toMatchObject({ summary: { points: ['New words.'] } })
    scope.stop()
  })

  it('keeps the next book’s re-ask when the last book’s re-ask fails late', async () => {
    let failFirst!: (error: Error) => void
    let finishSecond!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (failFirst = reject)))
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((resolve) => (finishSecond = resolve)))
      .mockResolvedValueOnce(ready)
    const read = ref(book)
    const { scope } = open(session(), () => read.value)
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    read.value = other
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)

    failFirst(new Error('down'))
    await flush()
    finishSecond(queued)
    await flush()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(5)
    expect(mocks.fetch).toHaveBeenLastCalledWith(other, { skipSummary: true })
    scope.stop()
  })

  it('leaves no re-ask behind when a re-ask fails after the component is gone', async () => {
    let fail!: (error: Error) => void
    mocks.fetch.mockResolvedValueOnce(queued).mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
    const { scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    scope.stop()
    fail(new Error('down'))
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the new session’s re-ask when a replaced session’s re-ask fails late', async () => {
    let failOld!: (error: Error) => void
    let finishNew!: (value: DiscoverOpinionsResponse) => void
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (failOld = reject)))
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((resolve) => (finishNew = resolve)))
      .mockResolvedValueOnce(ready)
    mocks.session = shallowRef(session().value) as unknown as typeof mocks.session
    const { scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    mocks.session.value = session().value
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(4)

    failOld(new Error('down'))
    await flush()
    finishNew(queued)
    await flush()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(5)
    scope.stop()
  })

  it('does not chase a newer answer when its own re-ask fails', async () => {
    let fail!: (error: Error) => void
    mocks.fetch
      .mockResolvedValueOnce(queued)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
      .mockResolvedValueOnce(ready)
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    const newer: DiscoverOpinionsResponse = { ...queued }
    current.value.opinions.set('w1', newer)
    fail(new Error('down'))
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(current.value.opinions.get('w1')).toBe(newer)
    scope.stop()
  })

  it('asks nothing when its re-ask fails while a summary is being written', async () => {
    let fail!: (error: Error) => void
    mocks.fetch.mockResolvedValueOnce(queued).mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
    const { current, scope } = open()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    current.value.summarizing.add('w1')
    fail(new Error('down'))
    await flush()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)

    current.value.summarizing.delete('w1')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    scope.stop()
  })
})
