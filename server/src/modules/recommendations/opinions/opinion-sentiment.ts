import type { DiscoverItemSentiment, DiscoverReaderSentiment, DiscoverTone } from '@bookorbit/types';

export const TONES: readonly DiscoverTone[] = ['positive', 'mixed', 'negative'];

export type ToneCounts = Record<DiscoverTone, number>;

/** `whole` split in proportion to `weights` as whole numbers adding to exactly `whole`, largest remainders rounded up first. */
function apportion(weights: number[], whole: number): number[] | null {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return null;
  const exact = weights.map((weight) => (weight * whole) / total);
  const parts = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let left = whole - parts.reduce((sum, value) => sum + value, 0), next = 0; left > 0; left--, next++) parts[order[next].index]++;
  return parts;
}

/** Whole percents of `counts` adding to exactly 100, largest remainders rounded up first; null when every count is zero. */
export function wholePercents(counts: number[]): number[] | null {
  return apportion(counts, 100);
}

function starCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Audible's whole rating spread from a reviews response's `overall_distribution`: 4-5 stars positive, 3 mixed, 1-2 negative. */
export function readerSentiment(distribution: Record<string, unknown> | null | undefined): DiscoverReaderSentiment | null {
  if (!distribution) return null;
  const positive = starCount(distribution.num_five_star_ratings) + starCount(distribution.num_four_star_ratings);
  const mixed = starCount(distribution.num_three_star_ratings);
  const negative = starCount(distribution.num_two_star_ratings) + starCount(distribution.num_one_star_ratings);
  const percents = wholePercents([positive, mixed, negative]);
  return percents
    ? { positive: percents[0], mixed: percents[1], negative: percents[2], count: positive + mixed + negative, counts: { positive, mixed, negative } }
    : null;
}

/**
 * The spread with its raw counts. A spread saved before counts existed gets them from its whole percents, so the
 * clients can add listeners and critics together without the saved copy being fetched again.
 */
export function readersWithCounts(readers: DiscoverReaderSentiment | null | undefined): DiscoverReaderSentiment | null {
  if (!readers) return null;
  if (readers.counts) return readers;
  const parts = apportion([readers.positive, readers.mixed, readers.negative], readers.count);
  return parts ? { ...readers, counts: { positive: parts[0], mixed: parts[1], negative: parts[2] } } : readers;
}

export function isTone(value: unknown): value is DiscoverTone {
  return typeof value === 'string' && (TONES as readonly string[]).includes(value);
}

export function toneCounts(tones: Iterable<DiscoverTone>): ToneCounts | null {
  const counts: ToneCounts = { positive: 0, mixed: 0, negative: 0 };
  let any = false;
  for (const tone of tones) {
    counts[tone]++;
    any = true;
  }
  return any ? counts : null;
}

/**
 * The critics' overall lean: the most common tone. A tie for most common is mixed, and so is a lean that has both
 * positive and negative reviews without a majority of them all.
 */
export function criticLean(counts: ToneCounts | null): DiscoverTone | null {
  if (!counts) return null;
  const total = counts.positive + counts.mixed + counts.negative;
  if (total === 0) return null;
  const top = Math.max(counts.positive, counts.mixed, counts.negative);
  const leaders = TONES.filter((tone) => counts[tone] === top);
  if (leaders.length > 1) return 'mixed';
  const [lead] = leaders;
  if (lead !== 'mixed' && counts.positive > 0 && counts.negative > 0 && top * 2 <= total) return 'mixed';
  return lead;
}

/** What a book card shows, saved per book so a page of cards is one cache read. */
export interface SavedSentiment extends DiscoverItemSentiment {
  /** True once an AI summary of the book's reviews is saved, so the warm-up job does not ask for one again. */
  summarized: boolean;
  /** True when the saved summary was written before critic tones and has critic reviews, so the warm-up rewrites it. Absent on older records. */
  needsTones?: boolean;
  /** True when the critic lean comes only from the sites' own verdicts, with no AI tone in it. Absent on a summary's lean and on older records. */
  fromSites?: true;
}

export function itemSentiment(saved: SavedSentiment): DiscoverItemSentiment {
  return { readersPositive: saved.readersPositive, critics: saved.critics };
}
