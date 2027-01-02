import { effectScope, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscoverItem, DiscoverOpinionsResponse } from '@bookorbit/types'

const mocks = vi.hoisted(() => {
  let current: unknown = null
  return {
    fetch: vi.fn<(...args: unknown[]) => Promise<DiscoverOpinionsResponse | null>>(),
    /** The light check for late reviews, apart from the full asks. An older server answers null. */
    check: vi.fn<(...args: unknown[]) => Promise<DiscoverOpinionsResponse | null>>(),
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

vi.mock('../api/discover', () => ({
  fetchDiscoverOpinions: (...args: [unknown, { recheck?: string }?]) => (args[1]?.recheck ? mocks.check(...args) : mocks.fetch(...args)),
}))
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
  mocks.check.mockReset().mockResolvedValue(null)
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

describe('useDiscoverOpinions late answers', () => {
  type Ask = { kind: 'full' | 'critics' | 'summary'; book: DiscoverItem; answer: (value: DiscoverOpinionsResponse | null) => void; fail: () => void }
  const critic = (source: 'kirkus' | 'bookmarks') => ({
    source,
    title: 'The Glass Orchard',
    url: `https://${source}.test/glass-orchard`,
    stars: null,
    publishedAt: '',
    tone: 'positive' as const,
  })
  const review = (source: 'hardcover' | 'goodreads') => ({ source, id: source, body: 'Lovely book', rating: 4, likes: 0 })
  const reddit = { summary: null, threads: [], otherComments: [{ id: 'c', text: 'Great', score: 1 }], alsoLiked: [] }
  const words = (...points: string[]) => ({ points, audibleReviews: 0, criticReviews: 0 })
  const both: DiscoverOpinionsResponse = { ...queued, summaryState: 'nothing', criticReviews: 'queued' }
  const withHardcover: DiscoverOpinionsResponse = { ...both, hardcover: undefined, siteReviews: [review('hardcover')] }
  const checked: DiscoverOpinionsResponse = { ...both, hardcover: undefined, critics: [critic('kirkus')] }

  /** Every ask waits until the test answers it. */
  function asks() {
    const sent: Ask[] = []
    const pending = (...args: unknown[]) =>
      new Promise<DiscoverOpinionsResponse | null>((resolve, reject) => {
        const options = args[1] as { recheck?: string } | undefined
        const kind = !options ? 'summary' : options.recheck ? 'critics' : 'full'
        sent.push({ kind, book: args[0] as DiscoverItem, answer: resolve, fail: () => reject(new Error('down')) })
      })
    mocks.fetch.mockImplementation(pending)
    mocks.check.mockImplementation(pending)
    const answer = async (ask: Ask | undefined, value: DiscoverOpinionsResponse | null) => {
      ask!.answer(value)
      await flush()
    }
    return { sent, answer, last: (kind: Ask['kind']) => sent.filter((ask) => ask.kind === kind).at(-1) }
  }
  const shown = (current: Ref<Session>, key = 'w1') => current.value.opinions.get(key) as DiscoverOpinionsResponse
  const sources = (answer: DiscoverOpinionsResponse) => [...answer.critics, ...(answer.siteReviews ?? [])].map(({ source }) => source)

  it.each(['critics', 'full'] as const)('keeps both the critics and Hardcover when the %s answer comes first', async (first) => {
    const { answer, last } = asks()
    const { current, scope } = open()
    await answer(last('full'), both)
    await vi.advanceTimersByTimeAsync(5_000)
    const values = { critics: checked, full: withHardcover }
    const second = first === 'critics' ? 'full' : 'critics'
    await answer(last(first), values[first])
    await answer(last(second), values[second])
    // The re-ask was sent before the check or after it: either way its own critics must not hide the later ones.
    expect(shown(current).siteReviews).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    for (const ask of ['critics', 'full'] as const) await answer(last(ask), values[ask])
    expect(sources(shown(current))).toEqual(['kirkus', 'hardcover'])
    scope.stop()
  })

  it('takes the critics of whichever ask was sent later', async () => {
    const { answer, last } = asks()
    const { current, scope } = open()
    await answer(last('full'), both)
    await vi.advanceTimersByTimeAsync(5_000)
    await answer(last('critics'), both)
    const slow = last('full')
    await vi.advanceTimersByTimeAsync(5_000)
    await answer(last('critics'), checked)
    await answer(slow, withHardcover)
    expect(sources(shown(current))).toEqual(['kirkus', 'hardcover'])

    await vi.advanceTimersByTimeAsync(5_000)
    const old = last('critics')
    scope.stop()
    const again = open(current)
    await answer(last('full'), { ...withHardcover, critics: [critic('kirkus'), critic('bookmarks')] })
    await answer(old, checked)
    expect(sources(shown(current))).toEqual(['kirkus', 'bookmarks', 'hardcover'])
    again.scope.stop()
  })

  it('does not let a critic check undo critics a later re-ask brought', async () => {
    const { answer, last, sent } = asks()
    const { current, scope } = open()
    await vi.advanceTimersByTimeAsync(4_000)
    await answer(last('full'), both)
    await vi.advanceTimersByTimeAsync(1_000)
    const check = last('critics')
    expect(sent.map(({ kind }) => kind)).toEqual(['full', 'critics'])
    await vi.advanceTimersByTimeAsync(4_000)
    await answer(last('full'), { ...withHardcover, critics: [critic('kirkus')] })
    await answer(check, { ...both, hardcover: undefined })
    expect(sources(shown(current))).toEqual(['kirkus', 'hardcover'])
    scope.stop()
  })

  it('asks for Hardcover again when a re-ask fails after a critic check was taken', async () => {
    const { answer, last, sent } = asks()
    const { current, scope } = open()
    await answer(last('full'), both)
    await vi.advanceTimersByTimeAsync(5_000)
    const reask = last('full')
    await answer(last('critics'), checked)
    reask!.fail()
    await flush()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sent.filter(({ kind }) => kind === 'full')).toHaveLength(3)
    await answer(last('full'), { ...withHardcover, critics: [critic('kirkus')] })
    expect(sources(shown(current))).toEqual(['kirkus', 'hardcover'])
    scope.stop()
  })

  it('takes the whole new answer on a reopen', async () => {
    const { answer, last } = asks()
    const current = session()
    current.value.opinions.set('w1', { ...both, hardcover: undefined, siteReviews: [], reddit: null })
    const { scope } = open(current)
    await answer(last('full'), {
      ...ready,
      critics: [critic('kirkus')],
      criticReviewsComplete: true,
      siteReviews: [review('hardcover'), review('goodreads')],
      reddit,
    })
    expect(sources(shown(current))).toEqual(['kirkus', 'hardcover', 'goodreads'])
    expect(shown(current)).toMatchObject({ reddit, criticReviewsComplete: true })
    expect(shown(current).criticReviews).toBeUndefined()
    scope.stop()
  })

  it.each(['limit', 'failed', 'ai_off'] as const)('keeps a shown %s summary on a reopen', async (summaryState) => {
    const { answer, last } = asks()
    const current = session()
    current.value.opinions.set('w1', { ...both, hardcover: undefined, summary: words('Old words.'), summaryState })
    const { scope } = open(current)
    await answer(last('full'), { ...withHardcover, summary: null, summaryState: 'deferred' })
    expect(shown(current)).toMatchObject({ summaryState, summary: words('Old words.'), siteReviews: [review('hardcover')] })
    scope.stop()
  })

  it('takes a reopen’s answer over that of a re-ask left from before, whichever comes last', async () => {
    for (const oldLast of [false, true]) {
      const { answer, last } = asks()
      const first = open()
      await answer(last('full'), both)
      await vi.advanceTimersByTimeAsync(5_000)
      const old = last('full')
      first.scope.stop()
      const again = open(first.current)
      const fresh = { ...withHardcover, siteReviews: [review('hardcover'), review('goodreads')] }
      const replies = [() => answer(old, withHardcover), () => answer(last('full'), fresh)]
      for (const reply of oldLast ? replies.reverse() : replies) await reply()
      expect(shown(first.current).siteReviews).toHaveLength(2)
      again.scope.stop()
    }
  })

  it('asks for Hardcover again when the book was closed and opened again before its first answer', async () => {
    const { answer, last, sent } = asks()
    const first = open()
    first.scope.stop()
    const again = open(first.current)
    expect(sent).toHaveLength(1)
    await answer(last('full'), queued)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent.map(({ kind }) => kind)).toEqual(['full', 'full'])
    await answer(last('full'), { ...withHardcover, criticReviews: undefined })
    expect(sources(shown(first.current))).toEqual(['hardcover'])
    again.scope.stop()
  })

  it('keeps looking for the critics while the newest of two reopens is under way, with another book between them', async () => {
    const { answer, sent } = asks()
    const current = session()
    current.value.opinions.set('w1', { ...both, hardcover: undefined })
    current.value.opinions.set('w2', ready)
    const read = ref(book)
    mocks.session = shallowRef(current.value) as unknown as typeof mocks.session
    const { scope, opinions } = open(current, () => read.value)
    read.value = other
    await flush()
    read.value = book
    await flush()
    expect(sent.map(({ book: { workKey } }) => workKey)).toEqual(['w1', 'w1'])
    const done = { ...ready, critics: [critic('kirkus')], criticReviewsComplete: true }
    sent[0]!.fail()
    await flush()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(sent).toHaveLength(2)
    await answer(sent[1], done)
    expect(opinions.criticsPending.value).toBe(false)
    expect(sources(shown(current))).toEqual(['kirkus'])
    scope.stop()
  })

  it('stores a late answer under its own book when another was opened meanwhile', async () => {
    const { answer, last } = asks()
    const read = ref(book)
    const current = session()
    current.value.opinions.set('w2', ready)
    mocks.session = shallowRef(current.value) as unknown as typeof mocks.session
    const { scope } = open(current, () => read.value)
    await answer(last('full'), both)
    await vi.advanceTimersByTimeAsync(5_000)
    const reask = last('full')
    read.value = other
    await flush()
    await answer(reask, withHardcover)
    expect(sources(shown(current))).toEqual(['hardcover'])
    expect(shown(current, 'w2')).toEqual(ready)
    scope.stop()
  })

  it('keeps what a reopen brought when the summary asked for meanwhile fails', async () => {
    const { answer, last } = asks()
    const current = session()
    current.value.opinions.set('w1', { ...both, hardcover: undefined, summaryState: 'deferred' })
    const { scope, opinions } = open(current)
    opinions.loadSummary()
    await answer(last('full'), { ...withHardcover, summaryState: 'deferred' })
    last('summary')!.fail()
    await flush()
    expect(sources(shown(current))).toEqual(['hardcover'])
    scope.stop()
  })

  describe('Hardcover in the checks', () => {
    const waiting: DiscoverOpinionsResponse = { ...queued, summaryState: 'nothing', siteReviews: [review('goodreads')] }
    const kinds = (sent: Ask[]) => sent.map(({ kind }) => kind)
    /** Answers the first ask and both early re-asks with "queued". */
    async function pastEarlyAsks(value = waiting) {
      const helpers = asks()
      const opened = open()
      for (const wait of [5_000, 15_000, 0]) {
        await helpers.answer(helpers.last('full'), value)
        await vi.advanceTimersByTimeAsync(wait)
      }
      expect(kinds(helpers.sent)).toEqual(['full', 'full', 'full'])
      return { ...helpers, ...opened }
    }

    it('go on each minute until its reviews arrive, and keep the other reviews', async () => {
      const { sent, answer, last, current, scope } = await pastEarlyAsks()
      await vi.advanceTimersByTimeAsync(10_000)
      for (let minute = 1; minute <= 3; minute++) {
        expect(kinds(sent).filter((kind) => kind === 'critics')).toHaveLength(minute)
        await answer(last('critics'), { ...waiting, siteReviews: [] })
        await vi.advanceTimersByTimeAsync(60_000)
      }
      await answer(last('critics'), { ...ready, summaryState: 'nothing', siteReviews: [review('hardcover')] })
      expect(sources(shown(current))).toEqual(['hardcover', 'goodreads'])
      expect(shown(current).hardcover).toBeUndefined()
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(sent).toHaveLength(7)
      scope.stop()
    })

    it('end when Hardcover has no reviews, and after half an hour', async () => {
      const first = await pastEarlyAsks()
      await vi.advanceTimersByTimeAsync(10_000)
      await first.answer(first.last('critics'), { ...ready, siteReviews: [] })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(first.sent).toHaveLength(4)
      expect(sources(shown(first.current))).toEqual(['goodreads'])
      first.scope.stop()

      const { sent, answer, last, scope } = await pastEarlyAsks()
      await vi.advanceTimersByTimeAsync(10_000)
      for (let minute = 0; minute < 40; minute++) {
        if (last('critics')) await answer(last('critics'), { ...waiting, siteReviews: [] })
        await vi.advanceTimersByTimeAsync(60_000)
      }
      expect(kinds(sent).filter((kind) => kind === 'critics')).toHaveLength(30)
      scope.stop()
    })

    it('stop at once with an older server, whose checks say nothing of Hardcover', async () => {
      const { sent, answer, last, current, scope } = await pastEarlyAsks()
      await vi.advanceTimersByTimeAsync(10_000)
      await answer(last('critics'), ready)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(sent).toHaveLength(4)
      expect(sources(shown(current))).toEqual(['goodreads'])
      scope.stop()
    })

    it('serve both with one request, and do not show the critics as looked for when only Hardcover is', async () => {
      const { sent, answer, last, current, scope, opinions } = await pastEarlyAsks()
      expect(opinions.criticsPending.value).toBe(false)
      scope.stop()
      current.value.opinions.set('w1', { ...both, hardcover: 'queued' })
      const again = open(current)
      await answer(last('full'), { ...both, siteReviews: [] })
      await vi.advanceTimersByTimeAsync(5_000)
      const count = sent.length
      await answer(last('critics'), { ...both, hardcover: undefined, critics: [critic('kirkus')], siteReviews: [review('hardcover')] })
      expect(sources(shown(current))).toEqual(['kirkus', 'hardcover'])
      await answer(last('full'), { ...both, siteReviews: [review('goodreads')] })
      expect(sources(shown(current))).toEqual(['kirkus', 'hardcover', 'goodreads'])
      expect(sent).toHaveLength(count)
      again.scope.stop()
    })
  })
})
