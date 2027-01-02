import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { DiscoverItem, DiscoverOpinionsResponse } from '@bookorbit/types'
import { fetchDiscoverOpinions } from '../api/discover'
import { isCurrentSession, type DiscoverSession } from './discover-session'

const EARLY_CHECKS = [5_000, 10_000, 15_000, 30_000]
const MINUTE = 60_000
const LIMIT = 30 * MINUTE

export function isCriticSite(source: string): boolean {
  return source === 'kirkus' || source === 'bookmarks'
}

/** When an answer's parts were asked for: the critics, Hardcover and Goodreads may come from a later check than the rest. */
interface AskedAt {
  answer: number
  critics: number
}
const asked = new WeakMap<DiscoverOpinionsResponse, AskedAt>()
let asks = 0

/** The number of an ask about to be sent. Late answers are ordered by it, not by when they arrive. */
export function nextAsk(shown?: DiscoverOpinionsResponse): number {
  if (shown && !asked.has(shown)) asked.set(shown, { answer: 0, critics: 0 })
  return ++asks
}

export function askedBefore(shown: DiscoverOpinionsResponse, ask: number): boolean {
  return (asked.get(shown)?.answer ?? Infinity) <= ask
}

/** A full answer, with the critics of the shown one where those were asked for later. */
export function fullAnswer(result: DiscoverOpinionsResponse, ask: number, shown?: DiscoverOpinionsResponse): DiscoverOpinionsResponse {
  const critics = (shown && asked.get(shown)?.critics) ?? 0
  const answer = shown && critics > ask ? mergeCriticReviews(result, shown) : { ...result }
  asked.set(answer, { answer: ask, critics: Math.max(critics, ask) })
  return answer
}

function withCheckedCritics(shown: DiscoverOpinionsResponse, result: DiscoverOpinionsResponse, ask: number): DiscoverOpinionsResponse {
  const at = asked.get(shown)
  if (at && at.critics > ask) return shown
  const answer = mergeCriticReviews(shown, result)
  asked.set(answer, { answer: at?.answer ?? 0, critics: ask })
  return answer
}

const readersQueued = (answer?: DiscoverOpinionsResponse | null) => answer?.hardcover === 'queued' || answer?.goodreads === 'queued'

/** Older servers say nothing of these in a check. An answer still waiting for a site takes nothing of it away. */
function mergeReaderReviews(current: DiscoverOpinionsResponse, fresh: DiscoverOpinionsResponse): Partial<DiscoverOpinionsResponse> {
  if (!fresh.siteReviews) return {}
  const of = (answer: DiscoverOpinionsResponse, site: string) => (answer.siteReviews ?? []).filter(({ source }) => source === site)
  const waiting = fresh.hardcover === 'queued'
  const goodreads = of(of(fresh, 'goodreads').length ? fresh : current, 'goodreads')
  return {
    siteReviews: [...of(waiting ? current : fresh, 'hardcover'), ...goodreads],
    hardcover: waiting ? current.hardcover : undefined,
    goodreads: goodreads.length ? undefined : fresh.goodreads,
    goodreadsLater: goodreads.length ? undefined : fresh.goodreadsLater,
  }
}

export function mergeCriticReviews(current: DiscoverOpinionsResponse, fresh: DiscoverOpinionsResponse): DiscoverOpinionsResponse {
  const previous = current.critics.filter(({ source }) => isCriticSite(source))
  const other = current.critics.filter(({ source }) => !isCriticSite(source))
  const next = fresh.critics.filter(({ source }) => isCriticSite(source))
  const counts = { positive: 0, mixed: 0, negative: 0 }
  for (const tone of ['positive', 'mixed', 'negative'] as const) {
    const otherCount =
      current.criticTone == null
        ? other.filter((review) => review.tone === tone).length
        : current.criticTone[tone] - previous.filter((review) => review.tone === tone).length
    counts[tone] = Math.max(0, otherCount) + next.filter((review) => review.tone === tone).length
  }
  return {
    ...current,
    ...mergeReaderReviews(current, fresh),
    critics: [...other, ...next],
    criticTone: counts.positive || counts.mixed || counts.negative ? counts : null,
    criticReviews: fresh.criticReviews,
    criticReviewsComplete: fresh.criticReviewsComplete,
  }
}

export function useCriticReviewRecheck(
  book: () => DiscoverItem,
  session: Readonly<Ref<DiscoverSession | null>>,
  key: Readonly<Ref<string>>,
  answer: Readonly<Ref<DiscoverOpinionsResponse | null | undefined>>,
  active: () => boolean,
) {
  const stopped = ref(false)
  const criticsPending = computed(() => !stopped.value && answer.value?.criticReviews === 'queued')
  const readersPending = computed(() => !stopped.value && readersQueued(answer.value))
  const pending = computed(() => criticsPending.value || readersPending.value)
  let check: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let startedAt = Date.now()
  let attempt = 0
  let inFlight = false

  function cancel() {
    clearTimeout(check)
    check = undefined
  }

  function stop() {
    cancel()
    clearTimeout(expiry)
    expiry = undefined
    stopped.value = true
  }

  function schedule() {
    const current = session.value
    if (!current || !pending.value || !active() || check !== undefined || inFlight) return
    const work = key.value
    const open = generation
    // Without critics to look for there is no hurry: useDiscoverOpinions asks for Hardcover first, and Goodreads is slow.
    if (!criticsPending.value) attempt = Math.max(attempt, EARLY_CHECKS.length - 1)
    const dueAt = (index: number) => startedAt + (EARLY_CHECKS[index] ?? EARLY_CHECKS[3]! + (index - 3) * MINUTE)
    // One check makes up for all those missed while the page was hidden or the machine slept.
    while (dueAt(attempt + 1) <= Date.now()) attempt++
    const due = dueAt(attempt)
    if (due >= startedAt + LIMIT) return
    check = setTimeout(
      async () => {
        check = undefined
        if (open !== generation || !isCurrentSession(current) || key.value !== work || !active() || !pending.value) return
        if (current.summarizing.has(work)) {
          check = setTimeout(() => {
            check = undefined
            schedule()
          }, 1_000)
          return
        }
        if (!answer.value) return
        const ask = nextAsk(answer.value)
        attempt++
        inFlight = true
        try {
          const result = await fetchDiscoverOpinions(book(), { recheck: 'critics' })
          if (open !== generation || !isCurrentSession(current) || key.value !== work || !active() || !pending.value) return
          if (result === null) stop()
          else if (answer.value && !current.summarizing.has(work)) {
            const checked = withCheckedCritics(answer.value, result, ask)
            current.opinions.set(work, checked)
            if (!checked.criticReviews && !(readersQueued(checked) && result.siteReviews)) stop()
          }
        } catch {
          // Keep the shown reviews if the recheck fails.
        } finally {
          if (open === generation) {
            inFlight = false
            schedule()
          }
        }
      },
      Math.max(0, due - Date.now()),
    )
  }

  watch(
    [session, key],
    () => {
      generation++
      cancel()
      clearTimeout(expiry)
      expiry = undefined
      stopped.value = false
      startedAt = Date.now()
      attempt = 0
      inFlight = false
    },
    { immediate: true, flush: 'sync' },
  )
  watch(
    [pending, active],
    ([queued, visible], previous) => {
      if (!queued || !visible) cancel()
      if (!queued && previous?.[0]) stop()
      if (!queued) return
      expiry ??= setTimeout(stop, Math.max(0, startedAt + LIMIT - Date.now()))
      if (visible) schedule()
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    generation++
    cancel()
    clearTimeout(expiry)
  })
  return { criticsPending, readersPending }
}
