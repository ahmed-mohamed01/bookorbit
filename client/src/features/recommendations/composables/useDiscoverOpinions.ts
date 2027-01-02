import { computed, onScopeDispose, watch } from 'vue'
import type { DiscoverItem, DiscoverOpinionsResponse, DiscoverRedditComment, DiscoverTone } from '@bookorbit/types'
import { fetchDiscoverOpinions } from '../api/discover'
import { httpsUrl } from '../lib/discover-books'
import type { ToneCounts } from '../lib/discover-opinions-header'
import { isCurrentSession, useDiscoverSession, type DiscoverSession } from './discover-session'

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
// Hardcover reviews being fetched are asked for again while the book stays open.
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

export function useDiscoverOpinions(book: () => DiscoverItem) {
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
      if (!queued(asked)) return
      retryAttempt += 1
      fetchDiscoverOpinions(book(), { skipSummary: true }).then(
        (result) => {
          // A null answer is an older server's, and another answer, or a summary written meanwhile, is not replaced.
          if (!result || !isCurrentSession(current) || current.opinions.get(key) !== asked || current.summarizing.has(key)) return
          const answer =
            isAnswer(asked) && result.summaryState === 'deferred' && KEPT_SUMMARY_STATES.includes(asked.summaryState)
              ? { ...result, summary: asked.summary, summaryState: asked.summaryState }
              : result
          current.opinions.set(key, answer)
          if (!disposed && workKey.value === key && queued(answer)) scheduleRetry(current, key)
        },
        () => {
          if (
            !disposed &&
            workKey.value === key &&
            isCurrentSession(current) &&
            current.opinions.get(key) === asked &&
            !current.summarizing.has(key)
          ) {
            scheduleRetry(current, key)
          }
        },
      )
    }, delay)
    retryTimers.add(timer)
  }

  // The first ask is for sources only, so they show without waiting for a summary. A failed one is kept, and asked
  // again only on the next open or when the reader says so.
  function load() {
    const current = session.value
    const key = workKey.value
    cancelRetries()
    if (!current) return
    if (current.opinions.has(key) && current.opinions.get(key) !== 'failed') {
      // The book was closed before its answer stopped saying queued.
      if (queued(current.opinions.get(key))) scheduleRetry(current, key)
      return
    }
    current.opinions.set(key, 'loading')
    fetchDiscoverOpinions(book(), { skipSummary: true }).then(
      (result) => {
        // Its own key, even if the reader moved on: a later open must not stay loading.
        if (!isCurrentSession(current)) return
        current.opinions.set(key, result)
        if (!disposed && workKey.value === key && queued(result)) scheduleRetry(current, key)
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
      load()
    },
    { immediate: true },
  )

  // A failed summary keeps the sources. Hardcover's re-asks can still update them during this open.
  function loadSummary() {
    const current = session.value
    const key = workKey.value
    if (!current || answer.value?.summaryState !== 'deferred' || current.summarizing.has(key)) return
    current.summarizing.add(key)
    fetchDiscoverOpinions(book())
      .then(
        (result) => {
          // A summary that came back was paid for, even if the reader moved on before it arrived.
          if (!result || !isCurrentSession(current)) return
          current.opinions.set(key, result)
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
