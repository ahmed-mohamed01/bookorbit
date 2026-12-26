import type { DiscoverReaderSentiment, DiscoverTone } from '@bookorbit/types'

export type ToneCounts = Record<DiscoverTone, number>

export const TONES: readonly DiscoverTone[] = ['positive', 'mixed', 'negative']

/** The top of "What readers say": every opinion counted once, listeners by their stars and critics by their AI tone. */
export interface OpinionsHeader {
  /** Audible's average out of five; null when Audible sent none, and the share positive leads instead. */
  rating: number | null
  /** Whole percent of every counted opinion that is positive; null when nothing is counted yet. */
  positivePercent: number | null
  total: number
  counts: ToneCounts
  /** Audible ratings and labelled critic reviews inside `total`. */
  ratings: number
  toned: number
  listeners: { rating: number | null; positivePercent: number | null; count: number } | null
  /** `counts` is null until the AI has labelled the critic reviews. */
  critics: { counts: ToneCounts | null; total: number } | null
}

const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** `whole` split in proportion to `weights` as whole numbers adding to exactly `whole`, largest remainders first, as the server does. */
function apportion(weights: number[], whole: number): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  if (total <= 0) return weights.map(() => 0)
  const exact = weights.map((weight) => (weight * whole) / total)
  const parts = exact.map(Math.floor)
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (let left = whole - parts.reduce((sum, value) => sum + value, 0), next = 0; left > 0; left--, next++) parts[order[next]!.index]!++
  return parts
}

/** Ratings in each group: the server's counts when they are whole and add up, else worked out from the shares (older servers). */
export function readerCounts(readers: DiscoverReaderSentiment): ToneCounts {
  const sent = readers.counts
  if (sent && TONES.every((tone) => isWhole(sent[tone])) && sent.positive + sent.mixed + sent.negative === readers.count) {
    return { positive: sent.positive, mixed: sent.mixed, negative: sent.negative }
  }
  const [positive, mixed, negative] = apportion(
    TONES.map((tone) => readers[tone]),
    readers.count,
  )
  return { positive: positive!, mixed: mixed!, negative: negative! }
}

export function opinionsHeader(input: {
  rating: number | null
  ratingCount: number | null
  readers: DiscoverReaderSentiment | null
  criticTone: ToneCounts | null
  criticCount: number
}): OpinionsHeader | null {
  const { rating, ratingCount, readers, criticTone, criticCount } = input
  const listenerCounts = readers ? readerCounts(readers) : null
  const toned = criticTone && criticTone.positive + criticTone.mixed + criticTone.negative > 0 ? criticTone : null
  const counts = Object.fromEntries(TONES.map((tone) => [tone, (listenerCounts?.[tone] ?? 0) + (toned?.[tone] ?? 0)])) as ToneCounts
  const total = counts.positive + counts.mixed + counts.negative
  const listenerTotal = readers?.count ?? ratingCount
  const listeners =
    (rating !== null || readers) && listenerTotal !== null ? { rating, positivePercent: readers?.positive ?? null, count: listenerTotal } : null
  const critics = criticCount > 0 ? { counts: toned, total: criticCount } : null
  if (!listeners && !critics) return null
  return {
    rating: listeners ? rating : null,
    positivePercent: total > 0 ? Math.round((counts.positive * 100) / total) : null,
    total,
    counts,
    ratings: listenerCounts ? readers!.count : 0,
    toned: toned ? toned.positive + toned.mixed + toned.negative : 0,
    listeners,
    critics,
  }
}
