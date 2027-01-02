import { Inject, Injectable } from '@nestjs/common';

import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { PrivateAddressException } from '../../../common/utils/ssrf.utils';
import { GoodreadsBudget } from '../lists/goodreads-budget';
import { robotsAllows, robotsCrawlDelay } from '../lists/goodreads-robots';
import { ListStoreRepository } from '../lists/list-store.repository';
import { DiscoverSourceError } from '../providers/discover-source';
import { isGoodreadsHost } from './web-source-coverage';
import {
  WEB_DAY_MS,
  WEB_HOUR_MS,
  WEB_MAX_REDIRECTS,
  WEB_PAGE_MAX_BYTES,
  WEB_PAGE_TIMEOUT_MS,
  WEB_REFUSED_MS,
  WEB_ROBOTS_MAX_BYTES,
  WEB_USER_AGENT,
} from './web-lists.config';

interface Refused {
  kind: 'refused';
  reason: 'robots' | 'status';
  /** With `unread`: the server error robots.txt was answered with. */
  status?: number;
  /** robots.txt could not be read, so the site did not refuse. */
  unread?: true;
  retryAfterSeconds?: number;
  challenge?: true;
}

export type PageOutcome = { crawlDelayMs?: number } & (
  | { kind: 'page'; url: string; html: string }
  /** The site said no: robots.txt, or a status that means "not for you". Never worked around. */
  | Refused
  /** Not something to read: a private address, another content type, too large, too many redirects. */
  | { kind: 'skipped'; reason: 'address' | 'type' | 'size' | 'redirects' | 'scheme' }
  | { kind: 'skipped'; reason: 'goodreads_budget'; detail: string }
  | { kind: 'failed'; reason: string }
);

const REFUSING_STATUSES = new Set([401, 402, 403, 407, 429, 451]);
const HTML_TYPES = /^(?:text\/html|application\/xhtml\+xml)\b/i;

interface Robots {
  /** Null when nothing may be read. */
  rules: string | null;
  unread?: true;
  status?: number;
  retryAfterSeconds?: number;
  challenge?: true;
}

interface Fetched {
  response: Response;
  url: URL;
}

class RedirectLimitError extends Error {}
class SchemeError extends Error {}
class RobotsRefusal extends Error {
  constructor(readonly outcome: Refused) {
    super();
  }
}

/**
 * Reads pages that search results point at. Every hop is checked the same way: http or https only, the address it
 * resolves to may not be private, loopback or link-local, and that address is the one connected to, so a name that
 * changes its answer between the check and the request gets nowhere.
 */
@Injectable()
export class WebPageFetcher {
  private readonly robots = new Map<string, Robots & { until: number }>();

  constructor(
    @Inject(GoodreadsBudget) private readonly goodreadsBudget: GoodreadsBudget,
    @Inject(ListStoreRepository) private readonly lists: Pick<ListStoreRepository, 'goodreadsEnabled'>,
  ) {}

  async page(rawUrl: string, { critic = false } = {}): Promise<PageOutcome> {
    let crawlDelayMs = 0;
    const outcome = await this.readPage(rawUrl, critic, (delay) => {
      crawlDelayMs = Math.max(crawlDelayMs, delay);
    });
    return crawlDelayMs ? { ...outcome, crawlDelayMs } : outcome;
  }

  private async readPage(rawUrl: string, critic: boolean, crawlDelay: (delay: number) => void): Promise<PageOutcome> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { kind: 'skipped', reason: 'scheme' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'skipped', reason: 'scheme' };
    try {
      const refusal = (next: URL) => this.robotsRefusal(next, critic, crawlDelay);
      const refused = await refusal(url);
      if (refused) return refused;
      // Each redirect target must be allowed too, before it is asked for.
      const { response, url: finalUrl } = await this.get(url, 'text/html,application/xhtml+xml', refusal, critic);
      if (REFUSING_STATUSES.has(response.status) || response.status === 503) {
        await cancel(response);
        // A critic challenge is caught on every hop in get().
        const challenge = !critic && [429, 503].includes(response.status) && isChallenge(response);
        return { kind: 'refused', reason: 'status', status: response.status, ...(challenge ? { challenge } : retryAfter(response, critic, true)) };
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

  /**
   * robots.txt, read once a day per site, hourly while it cannot be read. A site whose robots.txt refuses us, or fails on
   * its side, is left alone. A critic site has its own cooldown, so its unread file is not kept but asked for after that.
   */
  private async robotsRefusal(url: URL, critic: boolean, crawlDelay: (delay: number) => void): Promise<Refused | null> {
    const key = critic ? `critic:${url.origin}` : url.origin;
    const cached = this.robots.get(key);
    const held = cached && cached.until > Date.now() ? cached : undefined;
    const { rules, ...detail } = held ?? (await this.readRobots(url, key, critic));
    // A kept answer asks for what is left of its wait, not for all of it again.
    if (held?.retryAfterSeconds) detail.retryAfterSeconds = (held.until - Date.now()) / 1000;
    if (rules !== null && robotsAllows(rules, url.pathname + url.search)) {
      if (critic) crawlDelay(robotsCrawlDelay(rules));
      return null;
    }
    if (cached) await this.checkGoodreads(url);
    return {
      kind: 'refused',
      reason: 'robots',
      ...(detail.unread ? { unread: true } : {}),
      ...(detail.status ? { status: detail.status } : {}),
      ...(detail.challenge ? { challenge: true } : {}),
      ...(detail.retryAfterSeconds !== undefined ? { retryAfterSeconds: detail.retryAfterSeconds } : {}),
    };
  }

  private async readRobots(url: URL, key: string, critic: boolean): Promise<Robots> {
    let robots: Robots;
    try {
      const { response } = await this.get(new URL('/robots.txt', url.origin), 'text/plain', undefined, critic);
      if (response.ok) robots = { rules: await readBoundedText(response, WEB_ROBOTS_MAX_BYTES) };
      else {
        await cancel(response);
        // RFC 9309: a missing file allows everything, a server error allows nothing. A refusal is read as one too.
        // For a web article a 429 only means later, so the file counts as unread. A challenge is a refusal.
        const challenge = !critic && isChallenge(response);
        const later = !critic && response.status === 429 && !challenge;
        if (challenge && response.status >= 500) robots = { rules: null };
        else if (response.status >= 500 || later)
          robots = { rules: null, unread: true, status: response.status, ...retryAfter(response, critic, later) };
        else if (critic && REFUSING_STATUSES.has(response.status)) robots = { rules: null, status: response.status, ...retryAfter(response, critic) };
        else robots = { rules: REFUSING_STATUSES.has(response.status) ? null : '' };
      }
    } catch (error) {
      if (isAddressRefusal(error) || error instanceof DiscoverSourceError) throw error;
      if (error instanceof RobotsRefusal) {
        robots = { rules: null, status: error.outcome.status, challenge: error.outcome.challenge };
      } else {
        const answered = error instanceof ResponseTooLargeError || error instanceof RedirectLimitError || error instanceof SchemeError;
        robots = { rules: null, ...(answered ? {} : { unread: true }) };
      }
    }
    if (!critic || (!robots.unread && robots.status !== 429)) {
      const unreadFor = Math.max(WEB_HOUR_MS, (robots.retryAfterSeconds ?? 0) * 1000);
      this.robots.set(key, { ...robots, until: Date.now() + (robots.unread ? unreadFor : WEB_DAY_MS) });
    }
    return robots;
  }

  private async get(start: URL, accept: string, refusal?: (next: URL) => Promise<Refused | null>, critic = false): Promise<Fetched> {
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
      if (critic && isChallenge(response)) {
        await cancel(response);
        throw new RobotsRefusal({ kind: 'refused', reason: 'status', status: response.status, challenge: true });
      }
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) return { response, url };
      await cancel(response);
      const next = new URL(location, url);
      if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new SchemeError();
      const refused = await refusal?.(next);
      if (refused) throw new RobotsRefusal(refused);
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

function isChallenge(response: Response): boolean {
  return response.headers.get('cf-mitigated')?.trim().toLowerCase() === 'challenge';
}

/** Read for a 429 or 503, and for a list only where a web article asks. */
function retryAfter(response: Response, critic: boolean, article = false): { retryAfterSeconds?: number } {
  const read = (critic || article) && (response.status === 429 || response.status === 503);
  if (!read) return {};
  const value = response.headers.get('retry-after')?.trim();
  if (!value) return {};
  const date = /[a-z]{3}.*[a-z]{3}/i.test(value) ? Date.parse(value) : NaN;
  const seconds = /^\d+$/.test(value) ? Number(value) : (date - Date.now()) / 1000;
  return seconds > 0 ? { retryAfterSeconds: Math.min(critic ? 86_400 : WEB_REFUSED_MS / 1000, seconds) } : {};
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
  if (error instanceof RobotsRefusal) return error.outcome;
  if (error instanceof DiscoverSourceError) return { kind: 'skipped', reason: 'goodreads_budget', detail: error.message };
  const name = error instanceof Error ? error.name : 'UnknownError';
  return { kind: 'failed', reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : name };
}
