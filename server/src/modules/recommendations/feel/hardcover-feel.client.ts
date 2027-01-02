import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { HardcoverClient } from '../../metadata-fetch/providers/hardcover/hardcover.client';
import type { HardcoverSearchDocument, HardcoverSearchResponse } from '../../metadata-fetch/providers/hardcover/hardcover.types';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { LIST_TIMEOUT_MS } from '../lists/list.config';
import type { FeelProfile } from '../pipeline/feel';
import { sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { asRecord, DiscoverSourceError } from '../providers/discover-source';
import { hardcoverFeel, hardcoverTags } from './hardcover-moods';
import { HARDCOVER_DOWN_REST_MS, HARDCOVER_THROTTLE_REST_SECONDS, HardcoverRestingError, REFUSED_REST_MS, hardcoverFailure } from './hardcover-rest';
import { MAX_REVIEWS_PER_SIDE, usableHardcoverReview, type ReaderReview } from './reader-reviews';

const SEARCH_LIMIT = 5;
const REST = 'hardcover-rest';
const REST_KEY = 'current';

interface HardcoverRest {
  /** A short hash of the API key it was made with: another key is asked at once. */
  key?: string;
  until: number;
  /** Throttles without an answer in between: each waits longer. */
  throttles: number;
  /** Until when only the review query rests: the key may not read reviews, or that query alone could not be answered. */
  reviewsUntil?: number;
}

/** Hardcover's reader average, 0 to 5 stars, and how many readers gave it. */
export interface HardcoverRating {
  rating: number;
  count: number;
}

export interface HardcoverFeelAnswer {
  /** Undefined when the book has no agreed moods. */
  feel: FeelProfile | undefined;
  rating: HardcoverRating | null;
  tags: string[];
  /** Absent when they were not asked for or could not be read; empty when the book has none to use. */
  reviews?: ReaderReview[];
  /** The reviews could not be read, so they are still to be asked for: the book's Hardcover ID. */
  reviewsDue?: number;
}

/**
 * The metadata client's book search, asked through `post` so a failure throws: its `searchBooks` reads a 401, a 5xx or
 * a network error as "no books", which would be saved as "Hardcover has no such book". The query is not exported.
 */
const SEARCH_BOOKS_QUERY = `
  query DiscoverFeelSearch($q: String!, $limit: Int!) {
    search(query: $q, query_type: "Book", per_page: $limit, page: 1) {
      results
    }
  }
`;

const TAGS_BY_ID_QUERY = `
  query DiscoverFeelTags($id: Int!) {
    books(where: { id: { _eq: $id } }) {
      id
      cached_tags
    }
  }
`;

/** Public reviews without spoilers. The readers who wrote them are not asked for. */
const READER_REVIEWS_QUERY = `
  query DiscoverReaderReviews($id: Int!) {
    liked: user_books(
      where: {
        book_id: { _eq: $id }
        has_review: { _eq: true }
        review_has_spoilers: { _eq: false }
        sponsored_review: { _eq: false }
        privacy_setting_id: { _eq: 1 }
        rating: { _gte: 4 }
      }
      order_by: { likes_count: desc }
      limit: ${MAX_REVIEWS_PER_SIDE}
    ) {
      id
      rating
      likes_count
      review_raw
    }
    disliked: user_books(
      where: {
        book_id: { _eq: $id }
        has_review: { _eq: true }
        review_has_spoilers: { _eq: false }
        sponsored_review: { _eq: false }
        privacy_setting_id: { _eq: 1 }
        rating: { _lt: 4 }
      }
      order_by: { likes_count: desc }
      limit: ${MAX_REVIEWS_PER_SIDE}
    ) {
      id
      rating
      likes_count
      review_raw
    }
  }
`;

/**
 * Reads the moods Hardcover readers tagged a book with, through the metadata provider's client, key and rate limit. The
 * metadata mapper keeps only genres, so this reads `cached_tags` itself rather than widening the upstream mapper.
 */
@Injectable()
export class HardcoverFeelClient {
  private readonly logger = new Logger(HardcoverFeelClient.name);
  /** When the review query last answered for any book, for the fill or an open (ms). */
  reviewsAnsweredAt = 0;
  private rest: HardcoverRest = { until: 0, throttles: 0 };
  /** The lookups under way: an open and the background fill can want the same book. */
  private readonly asking = new Map<string, Promise<ReaderReview[] | null | undefined>>();

  constructor(
    private readonly hardcover: HardcoverClient,
    private readonly providers: ProviderConfigService,
    private readonly cache: DiscoverStoreRepository,
  ) {}

  async apiKey(): Promise<string | null> {
    const { enabled, apiKey } = (await this.providers.getConfig()).hardcover;
    return enabled && apiKey.trim() ? apiKey : null;
  }

  /** Until when Hardcover is asked nothing (ms), by the background fill or an open; 0 when it may be asked. Never rejects. */
  async restingUntil(apiKey?: string): Promise<number> {
    const key = fingerprint(apiKey ?? (await this.apiKey().catch(() => null)));
    if (key && key !== this.rest.key) this.rest = { key, until: 0, throttles: 0 };
    if (!this.resting) {
      const startedAt = Date.now();
      try {
        const saved = await this.cache.get<HardcoverRest>('feel', REST, REST_KEY);
        if (saved?.key === this.rest.key && saved && !this.resting)
          this.rest = { ...saved, reviewsUntil: Math.max(saved.reviewsUntil ?? 0, this.rest.reviewsUntil ?? 0) };
      } catch (error) {
        this.logRestFailure('read', startedAt, error);
      }
    }
    return this.resting ? this.rest.until : 0;
  }

  /** As restingUntil, for the reviews: they also rest alone. */
  async reviewsRestingUntil(apiKey?: string): Promise<number> {
    const until = await this.restingUntil(apiKey);
    return this.reviewsResting ? Math.max(until, this.rest.reviewsUntil ?? 0) : until;
  }

  private get resting(): boolean {
    return Date.now() < this.rest.until;
  }

  private get reviewsResting(): boolean {
    return this.resting || Date.now() < (this.rest.reviewsUntil ?? 0);
  }

  /** Begins the rest a failed request asks for. One sent before a rest began can make it longer, but is no new throttle. */
  private async restAfter(error: unknown, apiKey: string): Promise<void> {
    const failure = hardcoverFailure(error);
    if (!failure || failure.kind === 'resting' || this.replaced(apiKey)) return;
    let { throttles } = this.rest;
    let ms = failure.kind === 'refused' ? REFUSED_REST_MS : HARDCOVER_DOWN_REST_MS;
    if (failure.kind === 'throttled') {
      if (this.resting && failure.retryAfterSeconds === undefined) return;
      const step = Math.min(throttles, HARDCOVER_THROTTLE_REST_SECONDS.length - 1);
      ms = (failure.retryAfterSeconds ?? HARDCOVER_THROTTLE_REST_SECONDS[step]) * 1000;
      if (!this.resting) throttles++;
    }
    await this.saveRest({ ...this.rest, until: Math.max(this.rest.until, Date.now() + ms), throttles });
    this.logger.log(
      `[discover.hardcover_rest] [start] reason=${failure.kind} seconds=${Math.ceil((this.rest.until - Date.now()) / 1000)} throttles=${throttles} - Hardcover rests`,
    );
  }

  /** After a whole read: the next throttle starts at the shortest wait again. */
  private async answered(): Promise<void> {
    if (this.rest.throttles && !this.resting) await this.saveRest({ ...this.rest, until: 0, throttles: 0 });
  }

  /** After a failed review query. Searches may still be answered, so only a throttle rests them too. */
  private async restAfterReviews(error: unknown, apiKey: string): Promise<void> {
    const kind = hardcoverFailure(error)?.kind;
    if (kind !== 'refused' && kind !== 'down') return this.restAfter(error, apiKey);
    if (this.replaced(apiKey)) return;
    const ms = kind === 'refused' ? REFUSED_REST_MS : HARDCOVER_DOWN_REST_MS;
    await this.saveRest({ ...this.rest, reviewsUntil: Math.max(this.rest.reviewsUntil ?? 0, Date.now() + ms) });
    this.logger.log(`[discover.hardcover_rest] [start] reason=reviews_${kind} seconds=${ms / 1000} - Hardcover review queries rest`);
  }

  /** A late failure of a key that was changed meanwhile says nothing about the new one. */
  private replaced(apiKey: string): boolean {
    return fingerprint(apiKey) !== this.rest.key;
  }

  private async saveRest(rest: HardcoverRest): Promise<void> {
    this.rest = rest;
    const startedAt = Date.now();
    try {
      await this.cache.set('feel', REST, REST_KEY, rest);
    } catch (error) {
      this.logRestFailure('write', startedAt, error);
    }
  }

  private logRestFailure(operation: 'read' | 'write', startedAt: number, error: unknown): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    this.logger.warn(
      `[discover.hardcover_rest] [fail] operation=${operation} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${operation} failed" - could not ${operation} the saved Hardcover rest`,
    );
  }

  /**
   * The book's reader-tagged feel and its reader rating, from one search; null when Hardcover has no such book. A failed
   * request throws, so it is never saved as a book Hardcover lacks. While Hardcover rests it throws without asking.
   */
  async feel(book: WorkRef, apiKey: string, withTags = true, withReviews = true): Promise<HardcoverFeelAnswer | null> {
    const key = workKey(book);
    if (await this.restingUntil(apiKey)) throw new HardcoverRestingError();
    const startedAt = Date.now();
    try {
      const answer = await this.read(book, apiKey, withTags, withReviews);
      await this.answered();
      this.logger.debug(
        `[discover.hardcover_feel] [end] workKey=${key} durationMs=${Date.now() - startedAt} tags=${withTags} found=${answer !== null} rated=${Boolean(answer?.rating)} moods=${Boolean(answer?.feel)} - read Hardcover feel`,
      );
      return answer;
    } catch (error) {
      await this.restAfter(error, apiKey);
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[discover.hardcover_feel] [fail] workKey=${key} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - could not read Hardcover feel`,
      );
      throw error;
    }
  }

  /**
   * The book's public reviews from one search, unless its Hardcover ID is known, and one review query, without tags:
   * empty when it has none, null when Hardcover has no such book. Undefined while Hardcover or its review query rests, so
   * nothing is asked. A failed request throws, which tells a caller that the reviews could not be read apart from a book
   * with none.
   */
  reviewsForOpen(book: WorkRef, apiKey: string, knownId?: number): Promise<ReaderReview[] | null | undefined> {
    const key = `${fingerprint(apiKey)}:${workKey(book)}`;
    const asked = this.asking.get(key) ?? this.askReviews(book, apiKey, knownId).finally(() => this.asking.delete(key));
    this.asking.set(key, asked);
    return asked;
  }

  private async askReviews(book: WorkRef, apiKey: string, knownId?: number): Promise<ReaderReview[] | null | undefined> {
    if (await this.reviewsRestingUntil(apiKey)) return undefined;
    let searched = knownId !== undefined;
    try {
      const id = knownId ?? (await this.match(book, apiKey))?.id;
      searched = true;
      if (id !== undefined && this.reviewsResting) return undefined;
      const reviews = id === undefined ? null : await this.readReviews(id, apiKey);
      await this.answered();
      return reviews;
    } catch (error) {
      await (searched ? this.restAfterReviews(error, apiKey) : this.restAfter(error, apiKey));
      throw error;
    }
  }

  private async match(book: WorkRef, apiKey: string): Promise<{ id: number; document: HardcoverSearchDocument } | undefined> {
    const query = `${book.title} ${book.authors[0] ?? ''}`.trim();
    const documents = await this.search(query, apiKey);
    const document = documents.find(({ title, author_names }) => sameWork({ title, authors: author_names ?? [] }, book));
    const id = Number(document?.id);
    return document && Number.isInteger(id) ? { id, document } : undefined;
  }

  private async read(book: WorkRef, apiKey: string, withTags: boolean, withReviews: boolean): Promise<HardcoverFeelAnswer | null> {
    const found = await this.match(book, apiKey);
    if (!found) return null;
    const { id, document: match } = found;
    const rating =
      typeof match.rating === 'number' && match.rating > 0 && typeof match.ratings_count === 'number' && match.ratings_count > 0
        ? { rating: match.rating, count: match.ratings_count }
        : null;
    if (!withTags) return { feel: undefined, rating, tags: [] };

    if (this.resting) throw new HardcoverRestingError();
    const body = await this.hardcover.post<unknown>('discover-feel-tags', TAGS_BY_ID_QUERY, { id }, apiKey, undefined, {
      timeoutMs: LIST_TIMEOUT_MS,
      surfaceFailures: true,
    });
    const books = asRecord(asRecord(body)?.data)?.books;
    if (!Array.isArray(books)) throw new DiscoverSourceError('Hardcover answered without books', 'source');
    const cachedTags = asRecord(books[0])?.cached_tags;
    const reviews = withReviews ? await this.reviews(id, workKey(book), apiKey) : {};
    return { feel: hardcoverFeel(cachedTags), rating, tags: hardcoverTags(cachedTags), ...reviews };
  }

  /**
   * Liked then disliked reviews, if they could be read: the book's moods are kept without them. Throws only when all of
   * Hardcover rests, which is not the book's failure: it is asked about again whole.
   */
  private async reviews(id: number, key: string, apiKey: string): Promise<Pick<HardcoverFeelAnswer, 'reviews' | 'reviewsDue'>> {
    if (this.resting) throw new HardcoverRestingError();
    if (this.reviewsResting) return { reviewsDue: id };
    const startedAt = Date.now();
    try {
      return { reviews: await this.readReviews(id, apiKey) };
    } catch (error) {
      await this.restAfterReviews(error, apiKey);
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[discover.hardcover_reviews] [fail] workKey=${key} durationMs=${Date.now() - startedAt} resting=${this.reviewsResting} errorClass=${errorClass} error="${detail}" - could not read Hardcover reviews`,
      );
      if (hardcoverFailure(error)?.kind === 'throttled') throw new HardcoverRestingError();
      return { reviewsDue: id };
    }
  }

  /** Liked then disliked reviews. Throws when they could not be read. */
  private async readReviews(id: number, apiKey: string): Promise<ReaderReview[]> {
    const body = await this.hardcover.post<unknown>('discover-reader-reviews', READER_REVIEWS_QUERY, { id }, apiKey, undefined, {
      timeoutMs: LIST_TIMEOUT_MS,
      surfaceFailures: true,
    });
    const data = asRecord(asRecord(body)?.data);
    if (!Array.isArray(data?.liked) || !Array.isArray(data.disliked)) throw new DiscoverSourceError('Hardcover answered without reviews', 'source');
    this.reviewsAnsweredAt = Date.now();
    return [...(data.liked as unknown[]), ...(data.disliked as unknown[])].flatMap(readerReview);
  }

  private async search(query: string, apiKey: string): Promise<HardcoverSearchDocument[]> {
    const body = await this.hardcover.post<HardcoverSearchResponse>(
      'discover-feel-search',
      SEARCH_BOOKS_QUERY,
      { q: query, limit: SEARCH_LIMIT },
      apiKey,
      undefined,
      {
        timeoutMs: LIST_TIMEOUT_MS,
        surfaceFailures: true,
      },
    );
    const hits = body?.data?.search?.results?.hits;
    if (!Array.isArray(hits)) throw new DiscoverSourceError('Hardcover answered without search hits', 'source');
    return hits.flatMap(({ document }) => (document ? [document] : []));
  }
}

function fingerprint(apiKey: string | null): string | undefined {
  return apiKey ? createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 12) : undefined;
}

function readerReview(value: unknown): ReaderReview[] {
  const row = asRecord(value);
  if (typeof row?.id !== 'number' || typeof row.rating !== 'number' || row.rating <= 0 || typeof row.review_raw !== 'string') return [];
  const text = usableHardcoverReview(row.review_raw);
  return text ? [{ id: String(row.id), text, rating: row.rating, likes: typeof row.likes_count === 'number' ? row.likes_count : 0 }] : [];
}
