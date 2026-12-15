import { Injectable, Logger } from '@nestjs/common';

import { HardcoverClient } from '../../metadata-fetch/providers/hardcover/hardcover.client';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { DiscoverSourceError } from '../providers/discover-source';
import { HARDCOVER_LIST_BOOK_FIELDS, parseHardcoverLists, parseHardcoverTrending, readTrendingIds } from './hardcover-lists.parser';
import type { ParsedList } from './list-book';
import { requestLists } from './list-request';
import { HARDCOVER_LIST_BOOKS, HARDCOVER_MIN_BOOKS, HARDCOVER_POPULAR_LISTS, HARDCOVER_TRENDING_BOOKS, LIST_TIMEOUT_MS } from './list.config';

const SOURCE = 'Hardcover';

const TRENDING_IDS_QUERY = `
  query DiscoverTrendingIds($limit: Int!) {
    books_trending(duration: month, limit: $limit, offset: 0) {
      ids
      error
    }
  }
`;

const BOOKS_BY_ID_QUERY = `
  query DiscoverBooksById($ids: [Int!]!) {
    books(where: { id: { _in: $ids } }) {
      ${HARDCOVER_LIST_BOOK_FIELDS}
    }
  }
`;

const POPULAR_LISTS_QUERY = `
  query DiscoverPopularLists($lists: Int!, $books: Int!, $minBooks: Int!) {
    lists(where: { public: { _eq: true }, books_count: { _gte: $minBooks } }, order_by: { likes_count: desc }, limit: $lists) {
      id
      name
      slug
      updated_at
      user { username }
      list_books(order_by: { position: asc }, limit: $books) {
        book {
          ${HARDCOVER_LIST_BOOK_FIELDS}
        }
      }
    }
  }
`;

/** Hardcover's trending books and most liked public lists, through the metadata provider's client, key and rate limit. */
@Injectable()
export class HardcoverListsClient {
  private readonly logger = new Logger(HardcoverListsClient.name);

  constructor(
    private readonly hardcover: HardcoverClient,
    private readonly providers: ProviderConfigService,
  ) {}

  /** Asked only while the Hardcover metadata provider is on with a key. */
  async enabled(): Promise<boolean> {
    return (await this.apiKey()) !== null;
  }

  async trending(): Promise<ParsedList[]> {
    const apiKey = await this.requireKey();
    return requestLists(this.logger, { event: 'discover.hardcover', source: SOURCE, fields: 'list=trending' }, async () => {
      const ids = readTrendingIds(await this.post('discover-trending-ids', TRENDING_IDS_QUERY, { limit: HARDCOVER_TRENDING_BOOKS }, apiKey));
      if (!ids || ids.length < HARDCOVER_MIN_BOOKS) return null;
      const books = await this.post('discover-trending-books', BOOKS_BY_ID_QUERY, { ids }, apiKey);
      const list = parseHardcoverTrending(books, ids, new Date());
      return list ? [list] : null;
    });
  }

  async popularLists(): Promise<ParsedList[]> {
    const apiKey = await this.requireKey();
    return requestLists(this.logger, { event: 'discover.hardcover', source: SOURCE, fields: 'list=popular' }, async () =>
      parseHardcoverLists(
        await this.post(
          'discover-popular-lists',
          POPULAR_LISTS_QUERY,
          { lists: HARDCOVER_POPULAR_LISTS, books: HARDCOVER_LIST_BOOKS, minBooks: HARDCOVER_MIN_BOOKS },
          apiKey,
        ),
      ),
    );
  }

  private async apiKey(): Promise<string | null> {
    const { enabled, apiKey } = (await this.providers.getConfig()).hardcover;
    return enabled && apiKey.trim() ? apiKey : null;
  }

  private async requireKey(): Promise<string> {
    const apiKey = await this.apiKey();
    if (!apiKey) throw new DiscoverSourceError('Hardcover is off or has no API key', 'source');
    return apiKey;
  }

  private post(op: string, query: string, variables: Record<string, unknown>, apiKey: string): Promise<unknown> {
    return this.hardcover.post<unknown>(op, query, variables, apiKey, undefined, { timeoutMs: LIST_TIMEOUT_MS, surfaceFailures: true });
  }
}
