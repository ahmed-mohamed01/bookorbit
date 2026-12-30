import type { DiscoverReviewFetching } from '@bookorbit/types';
import { BadRequestException, Injectable } from '@nestjs/common';

import { DiscoverStoreRepository } from '../discover-store.repository';

const SETTINGS_KEY = ['feel', 'settings', 'review-fetching'] as const;
const REDDIT_READS_PER_MONTH_MAX = 2_147_483_647;

export type ReviewFetchSettings = DiscoverReviewFetching['settings'];

export const REVIEW_FETCH_DEFAULTS: ReviewFetchSettings = {
  goodreadsReviews: false,
  redditReadsPerMonth: null,
  redditBooksPerDay: 25,
};
export const REDDIT_BOOKS_PER_DAY_MAX = 500;

const RANGES = {
  redditReadsPerMonth: [0, REDDIT_READS_PER_MONTH_MAX],
  redditBooksPerDay: [0, REDDIT_BOOKS_PER_DAY_MAX],
} as const;
type NumericField = keyof typeof RANGES;
const FIELDS = Object.keys(RANGES) as NumericField[];

@Injectable()
export class ReviewFetchSettingsService {
  constructor(private readonly cache: DiscoverStoreRepository) {}

  async read(): Promise<ReviewFetchSettings> {
    const row = await this.cache.get<unknown>(...SETTINGS_KEY);
    const raw = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
    return {
      goodreadsReviews: typeof raw.goodreadsReviews === 'boolean' ? raw.goodreadsReviews : REVIEW_FETCH_DEFAULTS.goodreadsReviews,
      redditReadsPerMonth: inRange('redditReadsPerMonth', raw.redditReadsPerMonth)
        ? raw.redditReadsPerMonth
        : REVIEW_FETCH_DEFAULTS.redditReadsPerMonth,
      redditBooksPerDay: inRange('redditBooksPerDay', raw.redditBooksPerDay) ? raw.redditBooksPerDay : REVIEW_FETCH_DEFAULTS.redditBooksPerDay,
    };
  }

  async set(change: Partial<ReviewFetchSettings>): Promise<ReviewFetchSettings> {
    if (change.goodreadsReviews !== undefined && typeof change.goodreadsReviews !== 'boolean') {
      throw new BadRequestException('goodreadsReviews must be a boolean');
    }
    const saved = await this.read();
    for (const field of FIELDS) {
      const value = change[field];
      if (value === undefined || (field === 'redditReadsPerMonth' && value === null)) continue;
      if (!inRange(field, value)) {
        const [min, max] = RANGES[field];
        throw new BadRequestException(`${field} must be an integer from ${min} to ${max}`);
      }
    }
    const next: ReviewFetchSettings = {
      goodreadsReviews: change.goodreadsReviews ?? saved.goodreadsReviews,
      redditReadsPerMonth: change.redditReadsPerMonth === undefined ? saved.redditReadsPerMonth : change.redditReadsPerMonth,
      redditBooksPerDay: change.redditBooksPerDay ?? saved.redditBooksPerDay,
    };
    await this.cache.set(...SETTINGS_KEY, next);
    return next;
  }
}

function inRange(field: NumericField, value: unknown): value is number {
  const [min, max] = RANGES[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}
