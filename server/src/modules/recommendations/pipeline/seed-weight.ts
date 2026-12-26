import type { ReadStatus } from '@bookorbit/types';

import {
  KEPT_GOING_SERIES_BOOKS,
  MAX_UNIT_WEIGHT,
  MIN_RECENCY,
  RECENCY_HALF_LIFE_DAYS,
  SEED_WEIGHTS,
  UNIT_SERIES_BONUS,
} from '../discover.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Opinion {
  /** Every edition's status, since a book can be finished in one format and open in another. */
  statuses: ReadonlySet<ReadStatus>;
  rating: number | null;
  /** Finished books of its series, this one included. */
  seriesFinished: number;
}

export function isFinished(statuses: ReadonlySet<ReadStatus>): boolean {
  return statuses.has('read') || statuses.has('rereading');
}

/** What the reader thinks of a book, from -1 to 1, or null when nothing says so yet. A half star sits between its neighbours. */
export function opinionWeight(opinion: Opinion): number | null {
  const { rating } = opinion;
  if (rating === null || Number.isInteger(rating)) return wholeStarOpinion(opinion);
  const [low, high] = [Math.floor(rating), Math.ceil(rating)].map((stars) => wholeStarOpinion({ ...opinion, rating: stars }));
  // Half a star has no zero side: the zero would read as unrated and lift it to a plain finish.
  if (Math.floor(rating) === 0) return high;
  return low === null || high === null ? (low ?? high) : (low + high) / 2;
}

function wholeStarOpinion({ statuses, rating, seriesFinished }: Opinion): number | null {
  if (!isFinished(statuses) && (statuses.has('reading') || statuses.has('on_hold')) && !statuses.has('abandoned')) return null;
  const disliked = [
    ...(rating === 1 ? [SEED_WEIGHTS.ratedOne] : []),
    ...(statuses.has('abandoned') ? [SEED_WEIGHTS.abandoned] : []),
    ...(rating === 2 ? [SEED_WEIGHTS.ratedTwo] : []),
  ];
  if (disliked.length) return Math.min(...disliked);

  if (rating === 5) return SEED_WEIGHTS.ratedFive;
  if (rating === 4) return statuses.has('rereading') ? SEED_WEIGHTS.rereading : SEED_WEIGHTS.ratedFour;
  if (!isFinished(statuses)) return null;
  if (rating === 3) return SEED_WEIGHTS.ratedThree;
  if (statuses.has('rereading')) return SEED_WEIGHTS.rereading;
  return seriesFinished >= KEPT_GOING_SERIES_BOOKS ? SEED_WEIGHTS.keptGoing : SEED_WEIGHTS.finished;
}

/** One weight for a whole series, so a long one counts for more than a single book but cannot own the profile. */
export function unitWeight(weights: number[], finished: number): number {
  const strongest = Math.max(...weights);
  const weight = (strongest > 0 ? strongest : Math.min(...weights)) * (1 + UNIT_SERIES_BONUS * Math.log(Math.max(1, finished)));
  return Math.max(-MAX_UNIT_WEIGHT, Math.min(MAX_UNIT_WEIGHT, weight));
}

export function recency(at: Date | null, now: Date, halfLifeDays = RECENCY_HALF_LIFE_DAYS, least = MIN_RECENCY): number {
  if (!at) return least;
  const days = Math.max(0, now.getTime() - at.getTime()) / DAY_MS;
  return Math.max(least, 0.5 ** (days / halfLifeDays));
}
