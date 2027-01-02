import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type { DiscoverItem, DiscoverOpinionsResponse, DiscoverRedditComment, DiscoverTone } from '@bookorbit/types'
import { fetchDiscoverOpinions } from '../api/discover'
import { httpsUrl } from '../lib/discover-books'
import type { ToneCounts } from '../lib/discover-opinions-header'
import { isCurrentSession, useDiscoverSession, type DiscoverSession } from './discover-session'
import { askedBefore, fullAnswer, nextAsk, useCriticReviewRecheck } from './useCriticReviewRecheck'

const CRITIC_ORIGINS: Record<string, string> = {
  guardian: 'https://www.theguardian.com',
  npr: 'https://apps.npr.org',
  kirkus: 'https://www.kirkusreviews.com',
  bookmarks: 'https://bookmarks.reviews',
}
const REDDIT_ORIGIN = 'https://www.reddit.com'
const REVIEW_SITES: ReadonlySet<string> = new Set(['hardcover', 'goodreads'])
const RATING_SITES: ReadonlySet<string> = new Set(['hardcover', 'goodreads', 'amazon'])
const TONES: readonly DiscoverTone[] = ['positive', 'mixed', 'negative']
// Hardcover reviews being fetched are asked for again soon after the open; the critic checks then ask for them too.
const RETRY_DELAYS = [5_000, 15_000] as const
/** A re-ask with skipSummary says deferred; a summary the reader was shown this way stays. */
const KEPT_SUMMARY_STATES: readonly DiscoverOpinionsResponse['summaryState'][] = ['limit', 'failed', 'ai_off']

type OpinionsAnswer = DiscoverOpinionsResponse | 'loading' | 'failed' | null | undefined
const isAnswer = (answer: OpinionsAnswer): answer is DiscoverOpinionsResponse => !!answer && answer !== 'loading' && answer !== 'failed'
const queued = (answer: OpinionsAnswer) => isAnswer(answer) && answer.hardcover === 'queued'

export type { ToneCounts }

const isTone = (value: unknown): value is DiscoverTone => TONES.includes(value as DiscoverTone)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isRating = (value: unknown): value is number => isCount(value) && value <= 5
const withText = (comments: DiscoverRedditComment[] | undefined) => (comments ?? []).filter(({ text }) => text?.trim())

/**
 * The critics' overall lean: the most common tone. A draw, or praise and pans both present with
 * neither a majority, reads as mixed so one review never outweighs an equal or near-equal other side.
 */
export function criticLean(counts: ToneCounts): DiscoverTone | null {
  const total = counts.positive + counts.mixed + counts.negative
  if (total <= 0) return null
  const [top, second] = [...TONES].sort((a, b) => counts[b] - counts[a])
  if (counts[top!] === counts[second!]) return 'mixed'
  if (counts.positive && counts.negative && counts[top!] * 2 <= total) return 'mixed'
  return top!
}

export function useDiscoverOpinions(book: () => DiscoverItem, active: () => boolean = () => true) {
  const session = useDiscoverSession()
  const workKey = computed(() => book().workKey)
  let disposed = false
  /** Re-asks sent while this book has been open; at most one per delay in RETRY_DELAYS. */
  let retryAttempt = 0
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()
  onScopeDispose(() => {
    disposed = true
    cancelRetries()
  })
  const entry = computed(() => session.value?.opinions.get(workKey.value))
  const loading = computed(() => entry.value === 'loading')
  const failed = computed(() => entry.value === 'failed')
  const answer = computed(() => (entry.value === 'loading' || entry.value === 'failed' ? null : entry.value))
  /** The ask of a reopen that is under way. */
  const refreshing = shallowRef<number>()
  const lateReviews = useCriticReviewRecheck(book, session, workKey, answer, () => active() && !refreshing.value)
  // The row is there from the start of a reopen, so nothing is put above text already shown.
  const criticsPending = computed(() => Boolean(refreshing.value) || lateReviews.criticsPending.value)
  const { readersPending } = lateReviews
  const audible = computed(() => {
    const rating = answer.value?.audible
    if (!rating) return null
    const url = httpsUrl(rating.url)
    return url ? { ...rating, url: url.href } : null
  })
  const critics = computed(() =>
    (answer.value?.critics ?? []).flatMap((review) => {
      const url = httpsUrl(review.url)
      return url && CRITIC_ORIGINS[review.source] === url.origin ? [{ ...review, url: url.href, tone: isTone(review.tone) ? review.tone : null }] : []
    }),
  )
  const readerReviews = computed(() => (answer.value?.reviews ?? []).filter((review) => review.body.trim() !== ''))
  // Absent from older servers. A source this client does not know is dropped, as an unknown critic is.
  const siteReviews = computed(() =>
    (answer.value?.siteReviews ?? []).filter(({ source, body, rating }) => REVIEW_SITES.has(source) && body?.trim() && isRating(rating)),
  )
  const siteRatings = computed(() =>
    (answer.value?.siteRatings ?? []).filter(({ source, rating }) => RATING_SITES.has(source) && isRating(rating) && rating > 0),
  )
  const alsoLiked = computed(() =>
    (answer.value?.reddit?.alsoLiked ?? []).filter(({ book }) => book?.workKey && book.title && book.workKey !== workKey.value),
  )
  // Null with no comments: the books liked beside this one then stand alone.
  const reddit = computed(() => {
    const sent = answer.value?.reddit
    if (!sent) return null
    const threads = (sent.threads ?? []).flatMap((thread) => {
      const url = httpsUrl(thread.url)
      return url?.origin === REDDIT_ORIGIN ? [{ ...thread, url: url.href, comments: withText(thread.comments) }] : []
    })
    const otherComments = withText(sent.otherComments)
    const summary = sent.summary?.trim() || null
    if (!threads.length && !otherComments.length && !summary) return null
    return {
      summary,
      threads,
      otherComments,
      alsoLiked: alsoLiked.value,
      commentCount: threads.reduce((sum, { comments }) => sum + comments.length, otherComments.length),
    }
  })
  // Shares of every Audible rating; dropped whole when any part is not a usable number.
  const readers = computed(() => {
    const shares = answer.value?.readers
    if (!shares || !(shares.count > 0) || !TONES.every((tone) => isCount(shares[tone]))) return null
    return shares
  })
  const criticTone = computed(() => {
    const counts = answer.value?.criticTone
    if (!counts || !TONES.every((tone) => isCount(counts[tone]))) return null
    const lean = criticLean(counts)
    return lean ? { counts, lean, total: counts.positive + counts.mixed + counts.negative } : null
  })
  // A deferred answer may carry an older summary, shown until the new one is written.
  const summary = computed(() => {
    const { summaryState, summary = null } = answer.value ?? {}
    return (summaryState === 'ready' || summaryState === 'deferred') && summary?.points.length ? summary : null
  })

  const summarizing = computed(() => session.value?.summarizing.has(workKey.value) ?? false)

  function cancelRetries() {
    for (const timer of retryTimers) clearTimeout(timer)
    retryTimers.clear()
  }

  /** Asks again while an answer still says Hardcover's reviews are on their way, and stops once one does not. */
  function scheduleRetry(current: DiscoverSession, key: string, delay: number | undefined = RETRY_DELAYS[retryAttempt]) {
    if (delay === undefined || retryTimers.size > 0) return
    const timer = setTimeout(() => {
      retryTimers.delete(timer)
      if (disposed || workKey.value !== key || !isCurrentSession(current)) return
      // A summary being written keeps its turn: the re-ask is put off as it was, without spending its attempt.
      if (current.summarizing.has(key)) {
        scheduleRetry(current, key, delay)
        return
      }
      const asked = current.opinions.get(key)
      if (!isAnswer(asked) || !queued(asked)) return
      retryAttempt += 1
      const ask = nextAsk(asked)
      const askAgain = () => {
        if (!disposed && workKey.value === key && isCurrentSession(current) && !current.summarizing.has(key) && queued(current.opinions.get(key)))
          scheduleRetry(current, key)
      }
      fetchDiscoverOpinions(book(), { skipSummary: true }).then(
        (result) => {
          // A null answer is an older server's. While a summary is written, its answer brings all there is.
          if (!result || !isCurrentSession(current) || current.summarizing.has(key)) return
          takeAnswer(current, key, result, ask)
          askAgain()
        },
        () => {
          const shown = current.opinions.get(key)
          if (isAnswer(shown) && askedBefore(shown, ask)) askAgain()
        },
      )
    }, delay)
    retryTimers.add(timer)
  }

  /** Takes a whole answer unless one asked for later is shown, and keeps the summary the reader was shown. */
  function takeAnswer(current: DiscoverSession, key: string, result: DiscoverOpinionsResponse, ask: number) {
    const shown = current.opinions.get(key)
    if (!isAnswer(shown) || !askedBefore(shown, ask)) return
    const kept =
      result.summaryState === 'deferred' && KEPT_SUMMARY_STATES.includes(shown.summaryState)
        ? { ...result, summary: shown.summary, summaryState: shown.summaryState }
        : result
    current.opinions.set(key, fullAnswer(kept, ask, shown))
  }

  function refreshOpened(current: DiscoverSession, key: string, cached: DiscoverOpinionsResponse) {
    const ask = (refreshing.value = nextAsk(cached))
    void fetchDiscoverOpinions(book(), { skipSummary: true })
      .then(
        (result) => {
          if (result && isCurrentSession(current)) takeAnswer(current, key, result, ask)
        },
        () => {},
      )
      .finally(() => {
        if (disposed || refreshing.value !== ask) return
        refreshing.value = undefined
        if (queued(current.opinions.get(key))) scheduleRetry(current, key)
      })
  }

  // The first ask is for sources only, so they show without waiting for a summary. A failed one is kept, and asked
  // again only on the next open or when the reader says so.
  function load() {
    const current = session.value
    const key = workKey.value
    cancelRetries()
    if (!current) return
    const cached = current.opinions.get(key)
    if (current.opinions.has(key) && cached !== 'failed') {
      if (isAnswer(cached) && (cached.criticReviews || cached.criticReviewsComplete === false) && !current.summarizing.has(key)) {
        refreshOpened(current, key, cached)
      } else if (queued(cached)) {
        scheduleRetry(current, key)
      }
      return
    }
    current.opinions.set(key, 'loading')
    const ask = nextAsk()
    fetchDiscoverOpinions(book(), { skipSummary: true }).then(
      (result) => {
        // Its own key, even if the reader moved on: a later open must not stay loading.
        if (!isCurrentSession(current)) return
        current.opinions.set(key, result && fullAnswer(result, ask))
      },
      () => {
        if (isCurrentSession(current)) current.opinions.set(key, 'failed')
      },
    )
  }
  watch(
    [session, workKey],
    () => {
      retryAttempt = 0
      refreshing.value = undefined
      load()
    },
    { immediate: true },
  )
  // The first ask may have been sent by an earlier open of this book.
  watch(loading, (busy) => {
    if (!busy && session.value && !refreshing.value && queued(entry.value)) scheduleRetry(session.value, workKey.value)
  })

  // A failed summary keeps the sources. Hardcover's re-asks can still update them during this open.
  function loadSummary() {
    const current = session.value
    const key = workKey.value
    if (!current || answer.value?.summaryState !== 'deferred' || current.summarizing.has(key)) return
    current.summarizing.add(key)
    const ask = nextAsk()
    fetchDiscoverOpinions(book())
      .then(
        (result) => {
          // A summary that came back was paid for, even if the reader moved on before it arrived.
          if (!result || !isCurrentSession(current)) return
          current.opinions.set(key, fullAnswer(result, ask))
          if (disposed || workKey.value !== key) return
          cancelRetries()
        },
        () => {},
      )
      .finally(() => {
        current.summarizing.delete(key)
        if (!disposed && workKey.value === key && isCurrentSession(current) && queued(current.opinions.get(key))) {
          scheduleRetry(current, key)
        }
      })
  }

  return {
    answer,
    loading,
    failed,
    retry: load,
    audible,
    critics,
    criticsPending,
    readersPending,
    readerReviews,
    siteReviews,
    siteRatings,
    reddit,
    alsoLiked,
    readers,
    criticTone,
    summary,
    summarizing,
    loadSummary,
  }
}
