import { computed, watch } from 'vue'
import type { DiscoverItem, DiscoverTone } from '@bookorbit/types'
import { fetchDiscoverOpinions } from '../api/discover'
import { httpsUrl } from '../lib/discover-books'
import type { ToneCounts } from '../lib/discover-opinions-header'
import { isCurrentSession, useDiscoverSession } from './discover-session'

const CRITIC_ORIGINS: Record<string, string> = { guardian: 'https://www.theguardian.com', npr: 'https://apps.npr.org' }
const TONES: readonly DiscoverTone[] = ['positive', 'mixed', 'negative']

export type { ToneCounts }

const isTone = (value: unknown): value is DiscoverTone => TONES.includes(value as DiscoverTone)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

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
  const entry = computed(() => session.value?.opinions.get(workKey.value))
  const loading = computed(() => entry.value === 'loading')
  const answer = computed(() => (entry.value === 'loading' ? null : entry.value))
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
  const summary = computed(() => (answer.value?.summaryState === 'ready' ? answer.value.summary : null))
  const empty = computed(() => answer.value?.summaryState === 'nothing' && !audible.value && !critics.value.length && !readerReviews.value.length)

  const summarizing = computed(() => session.value?.summarizing.has(workKey.value) ?? false)

  // Opening details asks for sources only, so browsing never spends the reader's AI summary limit.
  watch(
    [session, workKey],
    ([current, key]) => {
      if (!current || current.opinions.has(key)) return
      current.opinions.set(key, 'loading')
      fetchDiscoverOpinions(book(), { skipSummary: true }).then(
        (result) => {
          if (isCurrentSession(current)) current.opinions.set(key, result)
        },
        () => {
          // Not kept, so the next open asks again.
          if (isCurrentSession(current)) current.opinions.delete(key)
        },
      )
    },
    { immediate: true },
  )

  // The summary is written only when the reader expands the block. A failure keeps the sources and retries on the next expand.
  function loadSummary() {
    const current = session.value
    const key = workKey.value
    if (!current || answer.value?.summaryState !== 'deferred' || current.summarizing.has(key)) return
    current.summarizing.add(key)
    fetchDiscoverOpinions(book())
      .then(
        (result) => {
          if (result && isCurrentSession(current)) current.opinions.set(key, result)
        },
        () => {},
      )
      .finally(() => current.summarizing.delete(key))
  }

  return { answer, loading, audible, critics, readerReviews, readers, criticTone, summary, empty, summarizing, loadSummary }
}
