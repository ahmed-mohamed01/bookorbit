import { workKey } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { SavedTaste } from '../tastes/taste-identity';
import {
  LOVED_RATING,
  LOVED_RATING_COUNT,
  MIN_RATED_TASTE_BOOKS,
  MIN_TASTE_RATING_COUNT,
  TASTE_RATING_COUNT_QUANTILE,
  TASTE_RATING_QUANTILE,
} from './picking-constants';

export interface RatingBar {
  rating: number;
  ratingCount: number;
}

function quantile(values: number[], fraction: number): number {
  return values.sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];
}

export function tasteRatingBars(tastes: readonly SavedTaste[], titles: Iterable<DiscoverTitle>): (RatingBar | undefined)[] {
  const rated = new Map<string, RatingBar>();
  for (const { title, authors, rating, ratingCount } of titles) {
    if (rating === null || ratingCount <= 0) continue;
    const key = workKey({ title, authors });
    if ((rated.get(key)?.ratingCount ?? 0) < ratingCount) rated.set(key, { rating, ratingCount });
  }
  return tastes.map(({ core, also }) => {
    const keys = new Set([...core, ...also].map((work) => workKey(work)));
    const own = [...keys].flatMap((key) => rated.get(key) ?? []);
    if (own.length < MIN_RATED_TASTE_BOOKS) return undefined;
    return {
      rating: Math.max(
        LOVED_RATING,
        quantile(
          own.map(({ rating }) => rating),
          TASTE_RATING_QUANTILE,
        ),
      ),
      ratingCount: Math.min(
        LOVED_RATING_COUNT,
        Math.max(
          MIN_TASTE_RATING_COUNT,
          quantile(
            own.map(({ ratingCount }) => ratingCount),
            TASTE_RATING_COUNT_QUANTILE,
          ),
        ),
      ),
    };
  });
}
