import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { readBoundedText } from '../../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { utcDay } from '../feel/feel-ai.service';
import { discoverListsConfig, LIST_TIMEOUT_MS } from '../lists/list.config';
import { RequestSpacer } from '../lists/request-spacer';
import { asRecord, DiscoverSourceError } from '../providers/discover-source';
import { ReviewFetchSettingsService, type ReviewFetchSettings } from '../reviews/review-fetch-settings.service';
import { readRedditComments, readRedditPost, REDDIT_ID, SUBREDDIT_NAME, type RedditComment, type RedditThread } from './reddit-data';
import { redditReadMonth, RedditReadsRepository } from './reddit-reads.repository';
import { reviewCommentAccountFilter } from './reddit-review-sampling';

const API_ORIGIN = 'https://api.redditapis.com';
const MAX_BYTES = 4 * 1024 * 1024;
const REQUEST_SPACING_MS = 2_000;
export const REDDIT_READS_PER_RUN = 40;
export const REDDIT_READS_KEPT = 300;

export interface RedditReadRun {
  remaining: number;
  rateLimited: boolean;
  blockedMonth?: string;
  priority?: 'club';
  reviews?: true;
  backgroundReview?: boolean;
  backgroundBlockedMonth?: string;
  creditStopped?: boolean;
  dailyBookCap?: number;
  reviewBook?: { key: string; cap: number };
  firstReadSent?: boolean;
  dailyBlocked?: boolean;
  bookBlocked?: boolean;
  unavailable?: boolean;
  canSend?: () => Promise<boolean>;
  queuePaused?: boolean;
  failure?: RedditReadFailure;
  retryAfterMs?: number;
  /** Of the last answer; absent when there was none. */
  status?: number;
}

export type RedditReadFailure = 'timeout' | 'server_error' | 'rate_limit' | 'other';

export interface RedditReadStatus {
  enabled: boolean;
  month: string;
  reads: number;
  cap: number;
  reviewReads: number;
  reviewCap: number;
  stopped: 'credit' | 'cap' | null;
}

type ReadResult = { json?: Record<string, unknown>; retry?: boolean; gone?: boolean };

@Injectable()
export class RedditClient {
  private readonly logger = new Logger(RedditClient.name);
  private readonly spacer = new RequestSpacer(REQUEST_SPACING_MS);
  private creditMonth?: string;

  constructor(
    @Inject(discoverListsConfig.KEY) private readonly config: Pick<ConfigType<typeof discoverListsConfig>, 'redditApisKey' | 'redditMonthlyReads'>,
    private readonly reads: RedditReadsRepository,
    private readonly settings: ReviewFetchSettingsService,
  ) {}

  get enabled(): boolean {
    return !!this.config.redditApisKey;
  }

  async status(settings?: Pick<ReviewFetchSettings, 'redditReadsPerMonth'>): Promise<RedditReadStatus> {
    const month = redditReadMonth();
    const [cap, usage, reviews] = await Promise.all([
      settings ? (settings.redditReadsPerMonth ?? this.config.redditMonthlyReads) : this.monthlyCap(),
      this.reads.get(month),
      this.reads.get(`reviews:${month}`),
    ]);
    return {
      enabled: this.enabled,
      month,
      reads: usage.reads,
      cap,
      reviewReads: reviews.reads,
      reviewCap: reviewCap(cap),
      stopped: usage.stopped ?? (usage.reads >= cap ? 'cap' : null),
    };
  }

  private async monthlyCap(): Promise<number> {
    const { redditReadsPerMonth } = await this.settings.read();
    return redditReadsPerMonth ?? this.config.redditMonthlyReads;
  }

  async searchThreads(run: RedditReadRun, query: string, limit = 10, subreddit?: string): Promise<RedditThread[] | null> {
    if (subreddit !== undefined && !SUBREDDIT_NAME.test(subreddit)) throw new DiscoverSourceError('Invalid subreddit name', 'lookup');
    const count = Math.min(30, Math.max(1, Math.trunc(limit) || 1));
    const url = new URL('/api/reddit/search', API_ORIGIN);
    url.search = new URLSearchParams({ q: query.slice(0, 500), limit: String(count) }).toString();
    if (subreddit !== undefined) url.searchParams.set('subreddit', subreddit);
    const { json: body } = await this.get(run, url);
    if (!Array.isArray(body?.posts)) return null;
    return body.posts.slice(0, count).flatMap((post) => readRedditPost(post, { allowSticky: run.priority === 'club' }) ?? []);
  }

  /** A subreddit's newest posts, one read. */
  async newestPosts(run: RedditReadRun, subreddit: string, limit = 100): Promise<RedditThread[] | null> {
    if (!SUBREDDIT_NAME.test(subreddit)) throw new DiscoverSourceError('Invalid subreddit name', 'lookup');
    const count = Math.min(100, Math.max(1, Math.trunc(limit) || 1));
    const url = new URL('/api/reddit/posts', API_ORIGIN);
    url.search = new URLSearchParams({ subreddit, sort: 'new', limit: String(count) }).toString();
    const { json: body } = await this.get(run, url);
    if (!Array.isArray(body?.posts)) return null;
    return body.posts.slice(0, count).flatMap((post) => readRedditPost(post) ?? []);
  }

  /** A subreddit's top posts over a window, one read. */
  async topPosts(run: RedditReadRun, subreddit: string, time: 'week' | 'month', limit = 100): Promise<RedditThread[] | null> {
    if (!SUBREDDIT_NAME.test(subreddit)) throw new DiscoverSourceError('Invalid subreddit name', 'lookup');
    const count = Math.min(100, Math.max(1, Math.trunc(limit) || 1));
    const url = new URL('/api/reddit/posts', API_ORIGIN);
    url.search = new URLSearchParams({ subreddit, sort: 'top', t: time, limit: String(count) }).toString();
    const { json: body } = await this.get(run, url);
    if (!Array.isArray(body?.posts)) return null;
    return body.posts.slice(0, count).flatMap((post) => readRedditPost(post) ?? []);
  }

  async thread(run: RedditReadRun, threadId: string, limit = 100): Promise<{ post: RedditThread; comments: RedditComment[] } | 'gone' | null> {
    if (!REDDIT_ID.test(threadId)) throw new DiscoverSourceError('Invalid Reddit thread ID', 'lookup');
    const url = new URL(`/api/reddit/post/${threadId}/comments`, API_ORIGIN);
    const { json: body, gone } = await this.get(run, url);
    const raw = asRecord(body?.post);
    if (
      gone ||
      (raw?.id === threadId &&
        (raw.over_18 === true ||
          (raw.stickied === true && run.priority !== 'club') ||
          typeof raw.removed_by_category === 'string' ||
          raw.text === '[removed]' ||
          raw.text === '[deleted]'))
    )
      return 'gone';
    const post = readRedditPost(raw, run.priority === 'club' ? { allowSticky: true, maxText: 12_000 } : undefined);
    if (post?.id !== threadId || !Array.isArray(body?.comments)) return null;
    const accept = run.reviews ? reviewCommentAccountFilter(post.title, post.body, raw?.author) : undefined;
    return { post, comments: readRedditComments(body.comments, limit, accept) };
  }

  private async get(run: RedditReadRun, url: URL): Promise<ReadResult> {
    const key = this.config.redditApisKey;
    if (!key) return {};
    const first = await this.attempt(run, url, key);
    return first.retry && run.priority !== 'club' ? this.attempt(run, url, key) : first;
  }

  private async attempt(run: RedditReadRun, url: URL, key: string): Promise<ReadResult> {
    const blocked = (month: string) => {
      if (run.reviews && this.creditMonth === month) {
        run.blockedMonth = month;
        run.creditStopped = true;
      }
      return (
        run.remaining <= 0 ||
        run.rateLimited ||
        run.unavailable ||
        run.dailyBlocked ||
        run.bookBlocked ||
        run.backgroundBlockedMonth === month ||
        run.queuePaused ||
        run.blockedMonth === month ||
        this.creditMonth === month
      );
    };
    if (blocked(redditReadMonth())) return {};
    return this.spacer.run(async () => {
      const month = redditReadMonth();
      if (blocked(month)) return {};
      const startedAt = Date.now();
      let status: number | 'unknown' = 'unknown';
      run.status = run.retryAfterMs = undefined;
      try {
        if (run.canSend) {
          const allowed = await run.canSend().catch(() => null);
          if (allowed === null) run.unavailable = true;
          else if (!allowed) run.queuePaused = true;
          if (!allowed) return {};
        }
        if (!(await this.reserve(run, month, startedAt))) return {};
        run.remaining -= 1;
        if (run.reviews) run.firstReadSent = true;
        const response = await safeFetch(url.href, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
        });
        status = run.status = response.status;
        run.failure = status === 429 ? 'rate_limit' : status >= 500 ? 'server_error' : 'other';
        if (response.ok) return { json: asRecord(JSON.parse(await readBoundedText(response, MAX_BYTES)) as unknown) };

        void response.body?.cancel().catch(() => undefined);
        this.logFailure(month, startedAt, status, 'HttpError', `HTTP ${status}`);
        if (status === 402) {
          this.creditMonth = month;
          if (run.reviews) {
            run.blockedMonth = month;
            run.creditStopped = true;
          }
          await this.reads.stopForCredit(month);
        }
        run.retryAfterMs = retryAfterMs(response.headers.get('retry-after'));
        if (status === 429) run.rateLimited = true;
        return { retry: status >= 500 && run.retryAfterMs === undefined, gone: status === 404 || status === 410 };
      } catch (error) {
        if (run.reviews && !run.firstReadSent) run.unavailable = true;
        const name = error instanceof Error ? error.name : '';
        run.failure = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'other';
        const errorClass = /^[\w.-]+$/.test(name) && !name.includes(key) ? name : 'UnknownError';
        const query = url.searchParams.get('q');
        const message = error instanceof Error && status === 'unknown' ? error.message.replaceAll(key, '[redacted]') : '';
        const redacted = query ? message.replaceAll(query, '[redacted]') : message;
        const detail = redacted.split(/(?:\s+for\s+)?https?:\/\/|\?|\b(?:q=|authorization\b|bearer\b|headers?\b|accept\s*:)/i, 1)[0].trim();
        this.logFailure(month, startedAt, status, errorClass, detail || 'Reddit request failed');
        return {};
      }
    });
  }

  private async reserve(run: RedditReadRun, month: string, now: number): Promise<boolean> {
    const cap = await this.monthlyCap().catch(() => null);
    if (cap === null) {
      if (run.reviews) run.unavailable = true;
      else run.blockedMonth = month;
      return false;
    }
    if (run.reviews) {
      const daily =
        (run.reviewBook || !run.firstReadSent) && run.dailyBookCap !== undefined ? { key: `books:${utcDay(now)}`, cap: run.dailyBookCap } : undefined;
      const allowance = reviewCap(cap);
      const kept = run.backgroundReview ? redditReadsKeptForOpens(allowance) : 0;
      const work = run.reviewBook && { ...run.reviewBook, started: new Date(now) };
      const result = await this.reads
        .reserveReview(month, cap, allowance, daily, work, kept > 0 ? allowance - kept : undefined)
        .catch(() => 'unavailable' as const);
      if (result === 'reserved') return true;
      if (result === 'unavailable') run.unavailable = true;
      else if (result === 'daily') run.dailyBlocked = true;
      else if (result === 'work') run.bookBlocked = true;
      else if (result === 'background') run.backgroundBlockedMonth = month;
      else run.blockedMonth = month;
      return false;
    }
    if (await this.reads.reserve(month, cap)) return true;
    run.blockedMonth = month;
    return false;
  }

  private logFailure(month: string, startedAt: number, status: number | 'unknown', errorClass: string, detail: string): void {
    this.logger.warn(
      `[discover.reddit_read] [fail] month=${month} durationMs=${Date.now() - startedAt} status=${status} errorClass=${errorClass} error="${sanitizeLogValue(detail)}" - reddit read failed`,
    );
  }
}

function retryAfterMs(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return;
  const wait = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return wait > 0 ? wait : undefined;
}

function reviewCap(monthlyCap: number): number {
  return Math.max(0, monthlyCap - REDDIT_READS_KEPT);
}

export function redditReadsKeptForOpens(reviewCap: number): number {
  return Math.min(100, Math.floor(reviewCap / 7));
}
