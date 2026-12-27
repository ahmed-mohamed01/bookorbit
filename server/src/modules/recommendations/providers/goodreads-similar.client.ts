import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { readBoundedText } from '../../../common/utils/bounded-response';
import { PROVIDER_TIMEOUT_MS } from '../../metadata-fetch/providers/provider-constants';
import { GOODREADS_CACHE_VERSION } from '../discover.constants';
import type { DiscoverCache } from '../discover-cache';
import type { GoodreadsBudget } from '../lists/goodreads-budget';
import {
  bookListsUrl,
  parseBookListsPage,
  parseReaderListPage,
  parseSimilarPage,
  readerListUrl,
  similarUrl,
  type ReaderList,
} from '../lists/goodreads-pages.parser';
import type { GoodreadsRobots } from '../lists/goodreads-robots';
import type { ListBook } from '../lists/list-book';
import { GOODREADS_ORIGIN, GOODREADS_PAGE_MAX_CHARACTERS, LIST_TIMEOUT_MS, LIST_USER_AGENT } from '../lists/list.config';
import { DiscoverSourceError, toSourceError } from './discover-source';

const ID = /^\d{1,12}$/;
const HOST = new URL(GOODREADS_ORIGIN).hostname;
const HEADERS = {
  // The same honest name robots.txt is read for. Goodreads challenges a borrowed browser name from a server.
  'User-Agent': LIST_USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export class GoodreadsSimilarClient {
  private readonly logger = new Logger(GoodreadsSimilarClient.name);

  constructor(
    private readonly budget: GoodreadsBudget,
    private readonly robots: GoodreadsRobots,
  ) {}

  async workId(bookId: string): Promise<string> {
    if (!ID.test(bookId)) throw new DiscoverSourceError('Invalid Goodreads book ID', 'lookup');
    const html = await this.page('book', `${GOODREADS_ORIGIN}/book/show/${bookId}`);
    const id = /"__typename":"Work","id":"[^"]+","legacyId":(\d{1,12})(?=[,}])/.exec(html ?? '')?.[1];
    if (!id) throw new DiscoverSourceError('Goodreads book page is missing a work ID', 'lookup');
    return id;
  }

  async similar(workId: string): Promise<ListBook[]> {
    if (!ID.test(workId)) throw new DiscoverSourceError('Invalid Goodreads work ID', 'lookup');
    const html = await this.page('similar', similarUrl(workId));
    if (html === null) return [];
    const list = parseSimilarPage(html, workId);
    if (!list) throw new DiscoverSourceError('Goodreads similar page could not be read', 'lookup');
    return list.books;
  }

  /** The reader-made lists that hold a book, by its Goodreads book ID. */
  async bookLists(bookId: string): Promise<ReaderList[]> {
    if (!ID.test(bookId)) throw new DiscoverSourceError('Invalid Goodreads book ID', 'lookup');
    const html = await this.page('lists', bookListsUrl(bookId));
    return html === null ? [] : parseBookListsPage(html);
  }

  /** The first page of books on a reader-made list. */
  async readerList(list: Pick<ReaderList, 'path'>): Promise<ListBook[]> {
    if (!/^\/list\/show\/\d{1,12}(\.[A-Za-z0-9_%.-]*)?$/.test(list.path)) throw new DiscoverSourceError('Invalid Goodreads list path', 'lookup');
    const html = await this.page('list', readerListUrl(list));
    return html === null ? [] : parseReaderListPage(html);
  }

  private async page(kind: 'book' | 'similar' | 'lists' | 'list', url: string, follow = true): Promise<string | null> {
    const started = Date.now();
    this.logger.debug(`[discover.goodreads_votes] [start] page=${kind} - Goodreads request started`);
    try {
      if (!(await this.robots.allows(url))) throw new DiscoverSourceError('Goodreads robots.txt disallows this path', 'lookup');
      const html = await this.budget.run(async () => {
        // The metadata provider follows redirects and reads the full body.
        const response = await fetch(url, {
          headers: HEADERS,
          redirect: 'manual',
          signal: AbortSignal.timeout(Math.min(LIST_TIMEOUT_MS, PROVIDER_TIMEOUT_MS.SCRAPE)),
        });
        const { status } = response;
        if (!response.ok || status === 202) {
          void response.body?.cancel().catch(() => undefined);
          if ([202, 403, 429, 503].includes(status)) this.refused();
          const location = response.headers.get('location');
          if (status >= 300 && status < 400 && location) {
            const target = new URL(location, url);
            if (kind === 'similar' && target.origin === GOODREADS_ORIGIN && /^\/book\/show\/\d/.test(target.pathname)) return null;
            const followed = { book: '/book/show/', similar: '/book/similar/', lists: '/list/book/', list: '/list/show/' }[kind];
            if (follow && target.origin === GOODREADS_ORIGIN && target.pathname.startsWith(followed)) {
              return target;
            }
          }
          throw new DiscoverSourceError('Goodreads page is unavailable', status >= 500 ? 'source' : 'lookup');
        }
        const body = await readBoundedText(response, GOODREADS_PAGE_MAX_CHARACTERS);
        if (/awsWafCookieDomainList|AwsWafIntegration|id=["']challenge-container["']/.test(body)) this.refused();
        return body;
      });
      if (html instanceof URL) {
        if (html.href === url) throw new DiscoverSourceError('Goodreads repeated a redirect', 'lookup');
        return await this.page(kind, html.href, false);
      }
      this.logger.debug(
        `[discover.goodreads_votes] [end] page=${kind} durationMs=${Date.now() - started} empty=${html === null} - Goodreads request completed`,
      );
      return html;
    } catch (error) {
      const failure = toSourceError('Goodreads', error);
      this.logger.warn(
        `[discover.goodreads_votes] [fail] page=${kind} durationMs=${Date.now() - started} errorClass=${failure.name} error="${sanitizeLogValue(failure.message)}" - Goodreads request failed`,
      );
      throw failure;
    }
  }

  private refused(): never {
    this.budget.stop();
    throw new DiscoverSourceError('Goodreads refused the request', 'source', true);
  }
}

export class GoodreadsSimilarService {
  private warming?: Promise<void>;

  constructor(
    private readonly cache: DiscoverCache,
    private readonly client?: Pick<GoodreadsSimilarClient, 'workId' | 'similar'>,
    private readonly enabled: () => Promise<boolean> = () => Promise.resolve(true),
    private readonly waitForFill = false,
  ) {}

  async forSeeds(ids: string[]): Promise<Map<string, ListBook[]>> {
    try {
      if (!ids.length || !(await this.enabled())) return new Map();
      const key = (id: string) => `${id}@${GOODREADS_CACHE_VERSION}`;
      const workIds = await this.cache.getMany<string>('goodreads-work', HOST, ids.map(key));
      const lists = await this.cache.getMany<ListBook[]>('goodreads-similar', HOST, [...new Set(workIds.values())].map(key));
      const answers = () =>
        new Map(
          ids.flatMap((id) => {
            const work = workIds.get(key(id));
            const books = work && lists.get(key(work));
            return books ? [[id, books]] : [];
          }),
        );
      const saved = answers();
      const missing = ids.filter((id) => !saved.has(id));
      if (!this.client || !missing.length) return saved;
      // Server builds use the cache while one background fill shares the list request budget.
      this.warming ??= this.fill(missing, this.client, key, workIds, lists).finally(() => {
        this.warming = undefined;
      });
      if (this.waitForFill) {
        await this.warming;
        return answers();
      }
      return saved;
    } catch {
      return new Map();
    }
  }

  private async fill(
    ids: string[],
    client: Pick<GoodreadsSimilarClient, 'workId' | 'similar'>,
    key: (id: string) => string,
    works: Map<string, string>,
    lists: Map<string, ListBook[]>,
  ): Promise<void> {
    for (const id of ids) {
      try {
        if (!(await this.enabled())) return;
        const work = works.get(key(id)) ?? (await client.workId(id));
        if (!works.has(key(id))) {
          await this.cache.set('goodreads-work', HOST, key(id), work);
          works.set(key(id), work);
        }
        if (!lists.has(key(work))) {
          const books = await client.similar(work);
          await this.cache.set('goodreads-similar', HOST, key(work), books);
          lists.set(key(work), books);
        }
      } catch (error) {
        if (!(error instanceof DiscoverSourceError) || error.scope === 'source') return;
      }
    }
  }
}
