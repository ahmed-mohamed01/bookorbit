import type { DiscoverReaderReview } from '@bookorbit/types';
import { Injectable } from '@nestjs/common';

import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import { stripHtml } from '../../metadata-fetch/providers/provider-utils';
import { DiscoverTitlesService } from '../discover-titles.service';
import { AudibleSimilarClient } from '../providers/audible-similar.client';
import { asRecord, DiscoverSourceError } from '../providers/discover-source';
import type { AudibleOpinions, AudibleReview, OpinionBook } from './opinion-sources';
import { readerSentiment } from './opinion-sentiment';
import { isOwnBook } from './store-match';

/** Reviews asked for per sort: two requests a book, the critical page smaller as it runs out of low ratings sooner. */
const FETCHED = { MostHelpful: 50, MostCritical: 30 } as const;
/** Reviews shown per kind, most helpful first: up to fifty in all. */
const SHOWN = { helpful: 35, critical: 15 } as const;
/** Reviews kept for the AI summary per kind, so a saved answer stays small. */
const KEPT_FOR_SUMMARY = { helpful: 25, critical: 15 } as const;

const wordSegments = new Intl.Segmenter(undefined, { granularity: 'word' });

function ratingOutOfFive(value: unknown): number | null {
  const rating = typeof value === 'string' ? Number(value) : value;
  return typeof rating === 'number' && rating > 0 && rating <= 5 ? rating : null;
}

function reviewText(value: unknown, maxLength: number): string {
  return typeof value === 'string'
    ? stripHtml(value.slice(0, maxLength * 2))
        .trim()
        .slice(0, maxLength)
    : '';
}

function displayText(value: unknown): string {
  return typeof value === 'string' ? htmlToPlainText(value, { preserveLineBreaks: true }).replace(/\s+/gu, ' ').trim() : '';
}

function limitBody(body: string): string {
  const limit = 2_000;
  if (body.length <= limit) return body;
  const boundary = wordSegments.segment(body).containing(limit - 1)?.index ?? 0;
  return `${body.slice(0, boundary).trimEnd()}…`;
}

function parsePage(page: Record<string, unknown> | null, url: string) {
  const rows: unknown[] = Array.isArray(page?.customer_reviews) ? page.customer_reviews.slice(0, FETCHED.MostHelpful) : [];
  const entries = rows.flatMap((row) => {
    const entry = asRecord(row);
    if (!entry || typeof entry.id !== 'string' || !entry.id) return [];
    const ratings = asRecord(entry.ratings);
    const review: AudibleReview = {
      id: entry.id,
      title: reviewText(entry.title, 250),
      body: reviewText(entry.body, 2_000),
      ratings: {
        overall: ratingOutOfFive(ratings?.overall_rating),
        story: ratingOutOfFive(ratings?.story_rating),
        performance: ratingOutOfFive(ratings?.performance_rating),
      },
      submittedAt: typeof entry.submission_date === 'string' ? entry.submission_date : null,
    };
    return [{ entry, review }];
  });
  const distribution = asRecord(asRecord(page?.rating)?.overall_distribution);
  const rating = ratingOutOfFive(distribution?.display_average_rating);
  const count = distribution?.num_ratings;
  return {
    entries,
    readers: readerSentiment(distribution),
    rating: rating !== null && typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? { rating, count, url } : null,
  };
}

function selectReviews(helpful: ReturnType<typeof parsePage>, critical: ReturnType<typeof parsePage>): DiscoverReaderReview[] {
  const reviews: DiscoverReaderReview[] = [];
  const seen = new Set<string>();
  for (const [kind, page, count] of [
    ['helpful', helpful, SHOWN.helpful],
    ['critical', critical, SHOWN.critical],
  ] as const) {
    const limit = reviews.length + count;
    for (const { entry, review } of page.entries) {
      if (reviews.length === limit) break;
      const { overall: rating, story, performance } = review.ratings;
      if (seen.has(review.id) || rating === null || !review.submittedAt || (kind === 'critical' && (rating < 1 || rating > 3))) continue;

      const body = displayText(entry.body);
      if (!body) continue;
      seen.add(review.id);
      reviews.push({
        source: 'audible',
        kind,
        title: displayText(entry.title),
        body: limitBody(body),
        rating,
        story,
        performance,
        submittedAt: review.submittedAt,
      });
    }
  }
  return reviews;
}

function summaryReviews(page: ReturnType<typeof parsePage>, limit: number): AudibleReview[] {
  return page.entries
    .map(({ review }) => review)
    .filter(({ title, body }) => title || body)
    .slice(0, limit);
}

function reviewCount(answer: AudibleOpinions | null | undefined): number {
  return answer ? new Set([...answer.helpful, ...answer.critical].map(({ id }) => id)).size : 0;
}

@Injectable()
export class AudibleOpinionsService {
  constructor(
    private readonly client: AudibleSimilarClient,
    private readonly titles: DiscoverTitlesService,
  ) {}

  async get(book: OpinionBook, region: string): Promise<AudibleOpinions | null> {
    const local = await this.store(book, region).catch((error: unknown) => {
      if (region === 'com' || this.throttled(error)) throw error;
      return undefined;
    });
    if (region === 'com' || reviewCount(local) >= 5) return local ?? null;
    const unchecked = (answer: AudibleOpinions | null) => answer && { ...answer, checked: undefined };

    try {
      const us = await this.store(book, 'com');
      if (local === undefined) return unchecked(us);
      if (us && (!local || reviewCount(us) > reviewCount(local) || (reviewCount(us) === reviewCount(local) && !local.rating))) return us;
      return local;
    } catch (error) {
      if (local) return unchecked(local);
      throw error;
    }
  }

  private throttled(error: unknown): boolean {
    return error instanceof DiscoverSourceError && error.throttled;
  }

  private async store(book: OpinionBook, region: string): Promise<AudibleOpinions | null> {
    const own = book.audibleId ? await this.product(book.audibleId, region) : null;
    if (own) return own;
    const match = await this.titles.matchTitle({ title: book.title, authors: [book.author], audibleId: null }, region);
    const usable = match && match.asin !== book.audibleId && (!book.audibleId || isOwnBook(match, book.title));
    const found = usable ? await this.product(match.asin, region) : null;
    return found ?? (book.audibleId ? { rating: null, readers: null, helpful: [], critical: [], reviews: [], checked: true } : null);
  }

  /** What a store's listeners say of an ID, or null when it does not sell it: for such an ID it invents a rating. */
  private async product(asin: string, region: string): Promise<AudibleOpinions | null> {
    const url = `https://www.audible.${region}/pd/${asin}`;
    const [helpful, critical] = await Promise.all(
      (['MostHelpful', 'MostCritical'] as const).map(async (sort) => {
        try {
          return parsePage(await this.client.reviews(asin, region, sort, FETCHED[sort]), url);
        } catch (error) {
          if (error instanceof DiscoverSourceError && error.status === 404) return parsePage(null, url);
          throw error;
        }
      }),
    );
    if (!helpful.entries.length && !critical.entries.length && !(await this.client.products([asin], region)).length) return null;
    const answer: AudibleOpinions = {
      audibleId: asin,
      rating: helpful.rating ?? critical.rating,
      readers: helpful.readers ?? critical.readers,
      helpful: summaryReviews(helpful, KEPT_FOR_SUMMARY.helpful),
      critical: summaryReviews(critical, KEPT_FOR_SUMMARY.critical),
      reviews: selectReviews(helpful, critical),
    };
    return answer.helpful.length || answer.critical.length || answer.reviews?.length ? answer : { ...answer, checked: true };
  }
}
