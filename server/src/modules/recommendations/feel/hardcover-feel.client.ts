import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { HardcoverClient } from '../../metadata-fetch/providers/hardcover/hardcover.client';
import type { HardcoverSearchDocument, HardcoverSearchResponse } from '../../metadata-fetch/providers/hardcover/hardcover.types';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { LIST_TIMEOUT_MS } from '../lists/list.config';
import type { FeelProfile } from '../pipeline/feel';
import { sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { asRecord, DiscoverSourceError } from '../providers/discover-source';
import { hardcoverFeel } from './hardcover-moods';

const SEARCH_LIMIT = 5;

/** Hardcover's reader average, 0 to 5 stars, and how many readers gave it. */
export interface HardcoverRating {
  rating: number;
  count: number;
}

export interface HardcoverFeelAnswer {
  /** Undefined when the book has no agreed moods. */
  feel: FeelProfile | undefined;
  rating: HardcoverRating | null;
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

/**
 * Reads the moods Hardcover readers tagged a book with, through the metadata provider's client, key and rate limit. The
 * metadata mapper keeps only genres, so this reads `cached_tags` itself rather than widening the upstream mapper.
 */
@Injectable()
export class HardcoverFeelClient {
  private readonly logger = new Logger(HardcoverFeelClient.name);

  constructor(
    private readonly hardcover: HardcoverClient,
    private readonly providers: ProviderConfigService,
  ) {}

  async apiKey(): Promise<string | null> {
    const { enabled, apiKey } = (await this.providers.getConfig()).hardcover;
    return enabled && apiKey.trim() ? apiKey : null;
  }

  /**
   * The book's reader-tagged feel and its reader rating, from one search; null when Hardcover has no such book. A failed
   * request throws, so it is never saved as a book Hardcover lacks.
   */
  async feel(book: WorkRef, apiKey: string, withTags = true): Promise<HardcoverFeelAnswer | null> {
    const key = workKey(book);
    const startedAt = Date.now();
    try {
      const answer = await this.read(book, apiKey, withTags);
      this.logger.debug(
        `[discover.hardcover_feel] [end] workKey=${key} durationMs=${Date.now() - startedAt} tags=${withTags} found=${answer !== null} rated=${Boolean(answer?.rating)} moods=${Boolean(answer?.feel)} - read Hardcover feel`,
      );
      return answer;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[discover.hardcover_feel] [fail] workKey=${key} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - could not read Hardcover feel`,
      );
      throw error;
    }
  }

  private async read(book: WorkRef, apiKey: string, withTags: boolean): Promise<HardcoverFeelAnswer | null> {
    const query = `${book.title} ${book.authors[0] ?? ''}`.trim();
    const documents = await this.search(query, apiKey);
    const match = documents.find((document) => sameWork({ title: document.title, authors: document.author_names ?? [] }, book));
    const id = Number(match?.id);
    if (!match || !Number.isInteger(id)) return null;
    const rating =
      typeof match.rating === 'number' && match.rating > 0 && typeof match.ratings_count === 'number' && match.ratings_count > 0
        ? { rating: match.rating, count: match.ratings_count }
        : null;
    if (!withTags) return { feel: undefined, rating };

    const body = await this.hardcover.post<unknown>('discover-feel-tags', TAGS_BY_ID_QUERY, { id }, apiKey, undefined, {
      timeoutMs: LIST_TIMEOUT_MS,
      surfaceFailures: true,
    });
    const books = asRecord(asRecord(body)?.data)?.books;
    if (!Array.isArray(books)) throw new DiscoverSourceError('Hardcover answered without books', 'source');
    return { feel: hardcoverFeel(asRecord(books[0])?.cached_tags), rating };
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
