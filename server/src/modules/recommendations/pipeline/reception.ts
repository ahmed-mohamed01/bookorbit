import type { DiscoverItemSentiment, DiscoverLane, DiscoverTone } from '@bookorbit/types';

import { median } from './feel';

/** Audible ratings at which a book's own positive share counts as much as its lane's typical share. */
export const SHARE_PRIOR_COUNT = 200;
/** Percentage points above or below the lane's typical share that take the share part to 1 or 0. */
export const SHARE_SPAN = 10;
const TONE_VALUE: Record<DiscoverTone, number> = { positive: 1, mixed: 0.5, negative: 0 };
const NEUTRAL = 0.5;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** A value drawn toward the typical one until enough people gave it (a Bayesian average, as IMDb's weighted rating). */
export function settled(value: number, count: number, typical: number, priorCount: number): number {
  return (count * value + priorCount * typical) / (count + priorCount);
}

export interface ReceptionRow {
  lane: DiscoverLane | null;
  /** Audible ratings behind the share. */
  count: number;
  sentiment: DiscoverItemSentiment | undefined;
}

/**
 * How each book's share of 4 and 5 star Audible ratings sits against its lane: 89% positive where 80% is typical is
 * good, 80% is ordinary. Undefined where no share is saved.
 */
export function shareParts(rows: ReceptionRow[]): (number | undefined)[] {
  const known = rows.flatMap(({ sentiment }) => (sentiment?.readersPositive == null ? [] : [sentiment.readersPositive]));
  const overall = median(known) ?? 0;
  const byLane = new Map<DiscoverLane | null, number[]>();
  for (const { lane, sentiment } of rows) {
    if (sentiment?.readersPositive == null) continue;
    byLane.set(lane, [...(byLane.get(lane) ?? []), sentiment.readersPositive]);
  }
  return rows.map(({ lane, count, sentiment }) => {
    const share = sentiment?.readersPositive;
    if (share == null) return undefined;
    const laneShares = byLane.get(lane) ?? [];
    const typical = laneShares.length >= 5 ? median(laneShares)! : overall;
    return clamp(NEUTRAL + (settled(share, count, typical, SHARE_PRIOR_COUNT) - typical) / (2 * SHARE_SPAN));
  });
}

/** The rating part and the share part together; a book with only one of them takes that one. */
export function receptionPart(rating: number, share: number | undefined): number {
  return share === undefined ? rating : (rating + share) / 2;
}

/**
 * The critics' lean, drawn halfway to neutral since it rests on few reviews. A book no critic reviewed is neutral:
 * most genre fiction never gets a newspaper review, and that is no mark against it.
 */
export function criticPart(lean: DiscoverTone | null | undefined): number {
  return lean ? (TONE_VALUE[lean] + NEUTRAL) / 2 : NEUTRAL;
}
