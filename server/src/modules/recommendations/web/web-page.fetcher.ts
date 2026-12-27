import { Inject, Injectable } from '@nestjs/common';

import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { PrivateAddressException } from '../../../common/utils/ssrf.utils';
import { GoodreadsBudget } from '../lists/goodreads-budget';
import { robotsAllows } from '../lists/goodreads-robots';
import { ListStoreRepository } from '../lists/list-store.repository';
import { DiscoverSourceError } from '../providers/discover-source';
import { isGoodreadsHost } from './web-source-coverage';
import { WEB_DAY_MS, WEB_MAX_REDIRECTS, WEB_PAGE_MAX_BYTES, WEB_PAGE_TIMEOUT_MS, WEB_ROBOTS_MAX_BYTES, WEB_USER_AGENT } from './web-lists.config';

export type PageOutcome =
  | { kind: 'page'; url: string; html: string }
  /** The site said no: robots.txt, or a status that means "not for you". Never worked around. */
  | { kind: 'refused'; reason: 'robots' | 'status'; status?: number }
  /** Not something to read: a private address, another content type, too large, too many redirects. */
  | { kind: 'skipped'; reason: 'address' | 'type' | 'size' | 'redirects' | 'scheme' }
  | { kind: 'skipped'; reason: 'goodreads_budget'; detail: string }
  | { kind: 'failed'; reason: string };

const REFUSING_STATUSES = new Set([401, 402, 403, 407, 429, 451]);
const HTML_TYPES = /^(?:text\/html|application\/xhtml\+xml)\b/i;

interface Fetched {
  response: Response;
  url: URL;
}

class RedirectLimitError extends Error {}
class SchemeError extends Error {}
class RobotsRefusal extends Error {}

/**
 * Reads pages that search results point at. Every hop is checked the same way: http or https only, the address it
 * resolves to may not be private, loopback or link-local, and that address is the one connected to, so a name that
 * changes its answer between the check and the request gets nowhere.
 */
@Injectable()
export class WebPageFetcher {
  private readonly robots = new Map<string, { rules: string | null; until: number }>();

  constructor(
    @Inject(GoodreadsBudget) private readonly goodreadsBudget: GoodreadsBudget,
    @Inject(ListStoreRepository) private readonly lists: Pick<ListStoreRepository, 'goodreadsEnabled'>,
  ) {}

  async page(rawUrl: string): Promise<PageOutcome> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { kind: 'skipped', reason: 'scheme' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'skipped', reason: 'scheme' };
    try {
      if (!(await this.allowed(url))) return { kind: 'refused', reason: 'robots' };
      // Each redirect target must be allowed too, before it is asked for.
      const { response, url: finalUrl } = await this.get(url, 'text/html,application/xhtml+xml', (next) => this.allowed(next));
      if (REFUSING_STATUSES.has(response.status) || response.status === 503) {
        await cancel(response);
        return { kind: 'refused', reason: 'status', status: response.status };
      }
      if (!response.ok) {
        await cancel(response);
        return { kind: 'failed', reason: `status ${response.status}` };
      }
      if (!HTML_TYPES.test(response.headers.get('content-type') ?? '')) {
        await cancel(response);
        return { kind: 'skipped', reason: 'type' };
      }
      return { kind: 'page', url: finalUrl.href, html: await readBoundedText(response, WEB_PAGE_MAX_BYTES) };
    } catch (error) {
      return failure(error);
    }
  }

  /** robots.txt, read once a day per site. A site whose robots.txt refuses us, or fails on its side, is left alone. */
  private async allowed(url: URL): Promise<boolean> {
    const cached = this.robots.get(url.origin);
    const rules = cached && cached.until > Date.now() ? cached.rules : await this.readRobots(url);
    const allowed = rules !== null && robotsAllows(rules, url.pathname + url.search);
    if (!allowed && cached) await this.checkGoodreads(url);
    return allowed;
  }

  private async readRobots(url: URL): Promise<string | null> {
    let rules: string | null;
    try {
      const { response } = await this.get(new URL('/robots.txt', url.origin), 'text/plain');
      if (response.ok) rules = await readBoundedText(response, WEB_ROBOTS_MAX_BYTES);
      else {
        await cancel(response);
        // RFC 9309: a missing file allows everything, a server error allows nothing. A refusal is read as one too.
        rules = response.status >= 500 || REFUSING_STATUSES.has(response.status) ? null : '';
      }
    } catch (error) {
      if (isAddressRefusal(error) || error instanceof DiscoverSourceError) throw error;
      rules = null;
    }
    this.robots.set(url.origin, { rules, until: Date.now() + WEB_DAY_MS });
    return rules;
  }

  private async get(start: URL, accept: string, mayFollow?: (next: URL) => Promise<boolean>): Promise<Fetched> {
    let url = start;
    for (let hop = 0; hop <= WEB_MAX_REDIRECTS; hop++) {
      await this.checkGoodreads(url);
      const request = () =>
        safeFetch(
          url.href,
          { headers: { 'User-Agent': WEB_USER_AGENT, Accept: accept }, signal: AbortSignal.timeout(WEB_PAGE_TIMEOUT_MS) },
          { pinResolvedAddress: true, blockLinkLocal: true, responseTimeoutMs: WEB_PAGE_TIMEOUT_MS },
        );
      const response = isGoodreadsHost(url.hostname)
        ? await this.goodreadsBudget.run(async () => {
            const fetched = await request();
            if ([403, 429, 503].includes(fetched.status)) this.goodreadsBudget.stop();
            return fetched;
          })
        : await request();
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) return { response, url };
      await cancel(response);
      const next = new URL(location, url);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new SchemeError();
      if (mayFollow && !(await mayFollow(next))) throw new RobotsRefusal();
      url = next;
    }
    throw new RedirectLimitError();
  }

  private async checkGoodreads(url: URL): Promise<void> {
    if (isGoodreadsHost(url.hostname) && !(await this.lists.goodreadsEnabled())) {
      throw new DiscoverSourceError('Goodreads is disabled', 'source');
    }
  }
}

async function cancel(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** undici reports a refused connect lookup as a TypeError whose cause is the policy's own error. */
function isAddressRefusal(error: unknown): boolean {
  return error instanceof PrivateAddressException || (error instanceof Error && error.cause instanceof PrivateAddressException);
}

function failure(error: unknown): PageOutcome {
  if (isAddressRefusal(error)) return { kind: 'skipped', reason: 'address' };
  if (error instanceof ResponseTooLargeError) return { kind: 'skipped', reason: 'size' };
  if (error instanceof RedirectLimitError) return { kind: 'skipped', reason: 'redirects' };
  if (error instanceof SchemeError) return { kind: 'skipped', reason: 'scheme' };
  if (error instanceof RobotsRefusal) return { kind: 'refused', reason: 'robots' };
  if (error instanceof DiscoverSourceError) return { kind: 'skipped', reason: 'goodreads_budget', detail: error.message };
  const name = error instanceof Error ? error.name : 'UnknownError';
  return { kind: 'failed', reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : name };
}
