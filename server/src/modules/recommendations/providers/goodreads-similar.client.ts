import type { DiscoverReviewFetching } from '@bookorbit/types';
import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { PROVIDER_RETRY, PROVIDER_TIMEOUT_MS } from '../../metadata-fetch/providers/provider-constants';
import { sleep } from '../../metadata-fetch/providers/provider-utils';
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
import { GoodreadsRobots } from '../lists/goodreads-robots';
import type { ListBook } from '../lists/list-book';
import { GOODREADS_ORIGIN, GOODREADS_PAGE_MAX_CHARACTERS, LIST_TIMEOUT_MS, LIST_USER_AGENT } from '../lists/list.config';
import { DiscoverSourceError, toSourceError } from './discover-source';
import { GOODREADS_HOST as HOST, goodreadsWorkKey as key, parseGoodreadsBookPage, saveBookPage, type GoodreadsBookPage } from './goodreads-book-page';

const ID = /^\d{1,12}$/;
const HEADERS = {
  // The same honest name robots.txt is read for. Goodreads challenges a borrowed browser name from a server.
  'User-Agent': LIST_USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const CHALLENGE = /awsWafCookieDomainList|AwsWafIntegration|id=["']challenge-container["']/;
const TRANSIENT = new Set([408, 425, 500, 502, 503, 504]);
const ROBOTS_LIMIT = 64 * 1024;
const MAX_RETRY_AFTER_SECONDS = 7 * 24 * 60 * 60;

export type GoodreadsStopReason = NonNullable<DiscoverReviewFetching['goodreads']['lastStop']>['reason'];

export class GoodreadsReviewRequestError extends Error {
  constructor(
    readonly outcome: 'blocked' | 'stopped' | 'robots' | 'disallowed' | 'gone' | 'failed',
    readonly status: number | null = null,
    readonly reason?: GoodreadsStopReason,
    readonly retryAfterSeconds?: number,
  ) {
    super(outcome);
  }
}

export interface GoodreadsReviewRequests {
  statuses: number[];
  sent: () => void;
  beforeRequest: (newPage: boolean) => Promise<boolean>;
}

function request(url: string, timeout = Math.min(LIST_TIMEOUT_MS, PROVIDER_TIMEOUT_MS.SCRAPE)): Promise<Response> {
  return fetch(url, { headers: HEADERS, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
}

async function readPage(response: Response, limit = GOODREADS_PAGE_MAX_CHARACTERS): Promise<{ body: string; challenge: boolean }> {
  const body = await readBoundedText(response, limit);
  return { body, challenge: CHALLENGE.test(body) };
}

function redirectTarget(response: Response, url: string): URL | undefined {
  const location = response.headers.get('location');
  if (response.status >= 300 && response.status < 400 && location) return new URL(location, url);
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null) return undefined;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return seconds > 0 ? Math.min(seconds, MAX_RETRY_AFTER_SECONDS) : 0;
}

function stopped(response: Response, reason: GoodreadsStopReason): never {
  void response.body?.cancel().catch(() => undefined);
  throw new GoodreadsReviewRequestError('stopped', response.status, reason, retryAfter(response) || undefined);
}

/** A failure of one page: it is gone, it failed this time, or the budget let no request out. */
export class GoodreadsPageError extends DiscoverSourceError {
  constructor(
    message: string,
    scope: 'source' | 'lookup',
    readonly reason: 'gone' | 'failed' | 'not sent',
    throttled = false,
  ) {
    super(message, scope, throttled);
  }
}

function noAnswer(error: unknown): never {
  if (error instanceof ResponseTooLargeError) throw error;
  throw new GoodreadsPageError('Goodreads request failed', 'source', 'failed');
}

export class GoodreadsSimilarClient {
  private readonly logger = new Logger(GoodreadsSimilarClient.name);
  private readonly bookPages = new Map<string, Promise<GoodreadsBookPage>>();

  constructor(
    private readonly budget: GoodreadsBudget,
    private readonly robots: GoodreadsRobots,
  ) {}

  async workId(bookId: string): Promise<string> {
    const { workId } = await this.bookPage(bookId);
    if (!workId) throw new DiscoverSourceError('Goodreads book page is missing a work ID', 'lookup');
    return workId;
  }

  /** Requests wait a minute or more for their turn, so two jobs that want the same page meanwhile share one request. */
  bookPage(bookId: string): Promise<GoodreadsBookPage> {
    const pending = this.bookPages.get(bookId);
    if (pending) return pending;
    const request = this.readBookPage(bookId).finally(() => this.bookPages.delete(bookId));
    this.bookPages.set(bookId, request);
    return request;
  }

  private async readBookPage(bookId: string): Promise<GoodreadsBookPage> {
    if (!ID.test(bookId)) throw new DiscoverSourceError('Invalid Goodreads book ID', 'lookup');
    const startedAt = Date.now();
    const page = parseGoodreadsBookPage((await this.page('book', `${GOODREADS_ORIGIN}/book/show/${bookId}`)) ?? '', bookId);
    if (page.problem === 'unreadable') {
      this.logger.warn(
        `[discover.goodreads_page] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=UnreadablePage error="book data not found" - Goodreads book page could not be read`,
      );
    }
    return page;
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

  reviewRobots(read: () => GoodreadsReviewRequests): GoodreadsRobots {
    return new GoodreadsRobots(() =>
      this.reviewResponse(`${GOODREADS_ORIGIN}/robots.txt`, read(), true).then((html) => {
        if (typeof html !== 'string' || !/^[ \t]*user-agent:[ \t]*[^#\s]/im.test(html)) throw new GoodreadsReviewRequestError('robots');
        return html;
      }),
    );
  }

  async reviewPage(bookId: string, robots: GoodreadsRobots, requests: GoodreadsReviewRequests): Promise<string> {
    if (!ID.test(bookId)) throw new GoodreadsReviewRequestError('gone');
    const url = `${GOODREADS_ORIGIN}/book/show/${bookId}`;
    if (!(await robots.allows(url))) throw new GoodreadsReviewRequestError('disallowed');
    const first = await this.reviewResponse(url, requests);
    if (typeof first === 'string') return first;
    if (first.href === url || first.origin !== GOODREADS_ORIGIN || !first.pathname.startsWith('/book/show/')) {
      throw new GoodreadsReviewRequestError('failed');
    }
    if (!(await robots.allows(first.href))) throw new GoodreadsReviewRequestError('disallowed');
    const followed = await this.reviewResponse(first.href, requests);
    if (typeof followed !== 'string') throw new GoodreadsReviewRequestError('failed');
    return followed;
  }

  private async reviewResponse(url: string, requests: GoodreadsReviewRequests, robots = false): Promise<string | URL> {
    const backoff = PROVIDER_RETRY.GOODREADS_TRANSIENT_BACKOFF_MS;
    for (let attempt = 0; attempt < PROVIDER_RETRY.GOODREADS_TRANSIENT_ATTEMPTS; attempt++) {
      if (attempt) await sleep(backoff[Math.min(attempt - 1, backoff.length - 1)]);
      if (!(await requests.beforeRequest(attempt === 0))) throw new GoodreadsReviewRequestError('blocked');
      requests.sent();
      const response = await request(url, robots ? LIST_TIMEOUT_MS : undefined).catch(() => {
        throw new GoodreadsReviewRequestError(robots ? 'robots' : 'failed');
      });
      const { status } = response;
      requests.statuses.push(status);
      if (status === 202) stopped(response, 'challenge');
      if (status === 401 || status === 403) stopped(response, 'refused');
      if (status === 429) stopped(response, 'too many requests');
      if (!robots && status >= 300 && status < 400) {
        void response.body?.cancel().catch(() => undefined);
        const target = this.reviewRedirect(response, url);
        if (target) return target;
      } else {
        const page = await readPage(response, robots ? ROBOTS_LIMIT : undefined).catch(() => null);
        if (page?.challenge) stopped(response, 'challenge');
        if (response.ok && page) return page.body;
        if (status === 503) {
          const wait = retryAfter(response);
          if (wait !== undefined) throw new GoodreadsReviewRequestError(robots ? 'robots' : 'failed', status, undefined, wait);
        }
        if (page && TRANSIENT.has(status) && attempt + 1 < PROVIDER_RETRY.GOODREADS_TRANSIENT_ATTEMPTS) continue;
        if (!robots && (status === 404 || status === 410)) throw new GoodreadsReviewRequestError('gone', status);
      }
      throw new GoodreadsReviewRequestError(robots ? 'robots' : 'failed', status);
    }
    throw new GoodreadsReviewRequestError(robots ? 'robots' : 'failed');
  }

  private reviewRedirect(response: Response, url: string): URL | undefined {
    try {
      return redirectTarget(response, url);
    } catch {
      throw new GoodreadsReviewRequestError('failed', response.status);
    }
  }

  private async page(kind: 'book' | 'similar' | 'lists' | 'list', url: string, follow = true): Promise<string | null> {
    const started = Date.now();
    let sent = false;
    this.logger.debug(`[discover.goodreads_votes] [start] page=${kind} - Goodreads request started`);
    try {
      if (!(await this.robots.allows(url))) throw new DiscoverSourceError('Goodreads robots.txt disallows this path', 'lookup');
      const html = await this.budget.run(async () => {
        sent = true;
        const response = await request(url).catch(noAnswer);
        const { status } = response;
        if (!response.ok || status === 202) {
          void response.body?.cancel().catch(() => undefined);
          if ([202, 403, 429, 503].includes(status)) this.refused();
          const target = redirectTarget(response, url);
          if (target) {
            if (kind === 'similar' && target.origin === GOODREADS_ORIGIN && /^\/book\/show\/\d/.test(target.pathname)) return null;
            const followed = { book: '/book/show/', similar: '/book/similar/', lists: '/list/book/', list: '/list/show/' }[kind];
            if (follow && target.origin === GOODREADS_ORIGIN && target.pathname.startsWith(followed)) {
              return target;
            }
          }
          if (status === 404 || status === 410) throw new GoodreadsPageError('Goodreads page is unavailable', 'lookup', 'gone');
          if (status >= 500) throw new GoodreadsPageError('Goodreads page is unavailable', 'source', 'failed');
          throw new DiscoverSourceError('Goodreads page is unavailable', 'lookup');
        }
        const { body, challenge } = await readPage(response).catch(noAnswer);
        if (challenge) this.refused();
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
      if (failure.throttled && !sent) {
        this.logger.debug(
          `[discover.goodreads_votes] [end] page=${kind} durationMs=${Date.now() - started} sent=false - Goodreads takes no requests now`,
        );
        throw new GoodreadsPageError(failure.message, 'source', 'not sent', true);
      }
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
    private readonly client?: Pick<GoodreadsSimilarClient, 'bookPage' | 'similar'>,
    private readonly enabled: () => Promise<boolean> = () => Promise.resolve(true),
    private readonly waitForFill = false,
  ) {}

  async forSeeds(ids: string[]): Promise<Map<string, ListBook[]>> {
    try {
      if (!ids.length || !(await this.enabled())) return new Map();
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
      this.warming ??= this.fill(missing, this.client, workIds, lists).finally(() => {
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
    client: Pick<GoodreadsSimilarClient, 'bookPage' | 'similar'>,
    works: Map<string, string>,
    lists: Map<string, ListBook[]>,
  ): Promise<void> {
    for (const id of ids) {
      try {
        if (!(await this.enabled())) return;
        const work = works.get(key(id)) ?? (await this.workId(id, client));
        if (!work) continue;
        works.set(key(id), work);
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

  private async workId(id: string, client: Pick<GoodreadsSimilarClient, 'bookPage'>): Promise<string | null> {
    // The reviews job may have saved this page since the fill started.
    const saved = await this.cache.get<string>('goodreads-work', HOST, key(id));
    if (saved) return saved;
    const page = await client.bookPage(id);
    await saveBookPage(this.cache, id, page);
    return page.workId;
  }
}
