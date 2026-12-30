import type { DiscoverReviewFetching } from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiClient } from '../../ai/ai-client.service';
import { AiError, type AiSlotChoice } from '../../ai/ai-client.types';
import { AiConnectionService } from '../../ai/ai-connection.service';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { FeelAiService, isAiOutage, utcDay } from '../feel/feel-ai.service';
import type { QueuedFeelBook } from '../feel/feel.service';
import { storable } from '../feel/reader-reviews';
import { WaitingBooks } from '../feel/waiting-books';
import { authorToken } from '../pipeline/work-identity';
import { ReviewFetchSettingsService, type ReviewFetchSettings } from '../reviews/review-fetch-settings.service';
import { ReviewWantedRepository } from '../reviews/review-wanted.repository';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import { RedditClient, redditReadsKeptForOpens, type RedditReadRun, type RedditReadStatus } from './reddit.client';
import type { RedditThread } from './reddit-data';
import {
  REDDIT_RESERVED_PROGRESS_PREFIX as RESERVED_PREFIX,
  REDDIT_REVIEW_PROGRESS as PROGRESS,
  redditReadMonth,
  RedditReadsRepository,
} from './reddit-reads.repository';
import { reviewBook, reviewKey, writtenReviewKey, type ReviewBook } from './reddit-review-book';
import {
  REVIEW_OUTPUT_TOKENS,
  REVIEW_PROMPT,
  reviewExcerpts,
  reviewWords,
  sampleReviewComments,
  type ReviewThread,
} from './reddit-review-extraction';
import { hasReviewWords, isFocusedReviewTitle, isLongReviewComment, isReviewAnnouncement, reviewThreadRank } from './reddit-review-sampling';
import { promptJson } from './reddit-thread-extraction';
import { addThreadWords, copyThreadWords, withRedditWriteLease } from './thread-words';

const DOMAIN = 'reddit-book-reviews';
const WAITING = 'reddit-book-reviews-waiting';
const LEASE = 'reddit-book-reviews-lease';
const FILL_LEASE = 'reddit-book-reviews-fill';
const FILL_GAP_MS = 2_000;
const PAGE_SIZE = 200;
const PAUSE = 'reddit-book-reviews-pause';
const READS_PER_BOOK = 3;
const BOOKS_KEPT_FOR_OPENS = 5;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const LOOKUP_LEASE_MS = 10 * 60_000;
const PROGRESS_TTL_MS = 7 * DAY_MS;
// A reserved checkpoint may have to wait out an entire UTC month.
const RESERVED_PROGRESS_TTL_MS = 31 * DAY_MS + PROGRESS_TTL_MS;
const FAILED_DAYS = [1, 3, 7, 30];
const MAX_TITLE_ALIASES = 8;

type AiRest = 'ai_calls' | 'ai_budget' | 'ai_unavailable';
type RestReason = AiRest | 'no_key' | 'credit' | 'cooldown' | 'rate_limit' | 'month' | 'monthly_reserve' | 'day' | 'settings' | 'taste_settings';
type Limits = Pick<ReviewFetchSettings, 'redditBooksPerDay' | 'redditReadsPerMonth'>;
type Rest = { reason: RestReason; since: number; until: number; limits?: Limits; aiConfig?: string };
type TimedPause = { until: number; aiConfig?: string };
type PauseValue = number | string | TimedPause;
type BackgroundStatus = DiscoverReviewFetching['reddit']['background'];

type Outcome = 'done' | 'nothing' | 'failed' | 'stopped' | 'not due' | 'busy';
type Finished = 'done' | 'nothing' | 'failed';
type QueuedReviewBook = QueuedFeelBook & { seriesName?: string | null; reviewTitles?: string[] };

interface SavedAnswer {
  version: 1;
  at: number;
  comments: number;
  threads: string[];
  tries: number;
  retryAt: number;
  source?: ReviewBook;
  commentIds?: string[];
}

interface Progress {
  version: 1;
  at: number;
  source: ReviewBook;
  threads: ReviewThread[];
  state: 'reading' | 'ready';
  outages?: number;
  pending?: { targets: { id: string; fallback: boolean }[]; remaining: number; afterAnnouncement: boolean };
}

interface Lookup {
  run: RedditReadRun;
  readLimit: number;
  progressKey: string;
  progress?: Progress;
  commentIds: string[];
  aiCalls: number;
}

@Injectable()
export class RedditBookReviewsService {
  private readonly logger = new Logger(RedditBookReviewsService.name);
  private readonly waiting: WaitingBooks;
  private readonly opening = new Set<string>();
  private draining?: Promise<void>;
  private wakeRequested = false;
  private lookingUp = false;
  private pausedUntil = 0;
  private aiPause?: TimedPause;
  private nextPruneAt = 0;
  private fillingOwn = false;
  private activeOwnLookup = false;
  private ownRest?: Rest;
  private ownEmptyUntil = 0;
  private skippedOwn?: { key: string; until: number };

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly reddit: RedditClient,
    private readonly settings: ReviewFetchSettingsService,
    private readonly feelAi: FeelAiService,
    private readonly ai: AiClient,
    private readonly connections: AiConnectionService,
    private readonly reads: RedditReadsRepository,
    private readonly wanted: ReviewWantedRepository,
    private readonly tastes: TasteSettingsService,
    private readonly aiSettings: AiSettingsService,
  ) {
    this.waiting = new WaitingBooks(cache, WAITING, queuedKey);
  }

  open(book: ReviewBook): void {
    if (!this.reddit.enabled || !authorToken(book.author)) return;
    const edition = writtenReviewKey(book);
    if (this.opening.has(edition)) return;
    this.opening.add(edition);
    const started = Date.now();
    void this.enqueue(reviewKey(book), book)
      .catch(() => this.queueFailed('add', started))
      .finally(() => this.opening.delete(edition));
  }

  resume(timer = false): void {
    if (!this.reddit.enabled) return;
    this.wakeRequested = true;
    if (this.activeOwnLookup || this.draining) return;
    const started = Date.now();
    this.draining = this.drain(timer)
      .catch(() => this.queueFailed('resume', started))
      .finally(() => {
        this.draining = undefined;
        if (this.wakeRequested) this.resume();
      });
  }

  /** Only the minute timer calls this. Each turn can look up one book. */
  async fillOwn(): Promise<void> {
    const started = Date.now();
    if (this.fillingOwn || started < this.ownEmptyUntil) return;
    this.fillingOwn = true;
    try {
      if (!(await this.canFillOwn(started))) return;
      if (this.draining) await this.draining;
      if (await this.yieldToOpens()) return;

      const now = new Date();
      const lease = new Date(now.getTime() + LOOKUP_LEASE_MS);
      if (!(await this.cache.claimLease('feel', FILL_LEASE, 'turn', now, lease))) return;
      try {
        const book = await this.nextOwn(now);
        if (!book) {
          this.ownEmptyUntil = Date.now() + HOUR_MS;
          return;
        }
        if (!(await this.tastes.matchModel()) || (await this.yieldToOpens())) return;
        this.activeOwnLookup = true;
        const outcome = await this.lookup(book, false).catch((error: unknown) => {
          this.lookupFailed(error, started, 'Could not finish the background lookup');
          return 'failed';
        });
        if (outcome === 'failed') this.skippedOwn = { key: reviewKey(book), until: Date.now() + HOUR_MS };
      } finally {
        const next = new Date(Date.now() + (this.activeOwnLookup ? FILL_GAP_MS : 0));
        try {
          await this.cache.releaseLease('feel', FILL_LEASE, 'turn', lease, next);
        } finally {
          this.activeOwnLookup = false;
          if (this.wakeRequested) this.resume();
        }
      }
    } catch (error) {
      this.lookupFailed(error, started, 'Could not run the background Reddit review fill');
      this.rest('settings', started + HOUR_MS);
    } finally {
      this.fillingOwn = false;
    }
  }

  private async yieldToOpens(): Promise<boolean> {
    if (this.lookingUp || this.draining || this.opening.size) return true;
    if (await this.hasNextBook()) {
      this.resume();
      return true;
    }
    return this.lookingUp || !!this.draining || this.opening.size > 0;
  }

  async backgroundStatus(settings: Limits, status: RedditReadStatus, booksToday: number): Promise<BackgroundStatus> {
    if (!status.enabled || settings.redditBooksPerDay <= BOOKS_KEPT_FOR_OPENS || !(await this.tastes.matchModel())) return 'off';
    if (status.stopped === 'credit') return 'stopped';
    if (status.stopped || status.reviewReads >= status.reviewCap || booksToday >= settings.redditBooksPerDay) return 'resting';
    if (this.atMonthlyReserve(status)) return 'monthly_reserve';
    if (booksToday >= settings.redditBooksPerDay - BOOKS_KEPT_FOR_OPENS) return 'resting';
    const now = Date.now();
    if (this.ownEmptyUntil > now || (this.ownRest && this.ownRest.until > now && !this.ownRest.limits)) return 'resting';
    if ((await this.timedPause(now, await this.readPauses())) || (await this.aiRestReason(now))) return 'resting';
    return 'waiting';
  }

  private async canFillOwn(now: number): Promise<boolean> {
    if (!this.reddit.enabled) return this.rest('no_key', Infinity);
    const rest = this.ownRest;
    let settings: ReviewFetchSettings | null | undefined;
    if (rest && now < rest.until) {
      if (rest.limits) {
        settings = await this.settings.read().catch(() => null);
        if (!settings) return this.rest('settings', now);
        if (sameLimits(rest.limits, settings)) return false;
      } else if (rest.aiConfig === undefined || (await this.aiConfiguration()) === rest.aiConfig) {
        return false;
      }
    } else if (rest?.reason === 'settings') {
      settings = await this.settings.read().catch(() => null);
      if (!settings) return this.rest('settings', now);
    }

    const taste = await this.tastes.matchModel().catch(() => undefined);
    if (taste === undefined) return this.rest('taste_settings', now);
    if (!taste) return false;
    settings ??= await this.settings.read().catch(() => null);
    if (!settings) return this.rest('settings', now);
    const dayCap = settings.redditBooksPerDay - BOOKS_KEPT_FOR_OPENS;
    if (dayCap <= 0) return false;

    const pause = await this.timedPause(now, await this.readPauses());
    if (pause) return this.rest('cooldown', pause.until, undefined, pause.aiConfig);

    const usage = await this.reddit.status(settings);
    if (usage.stopped === 'credit') return this.rest('credit', nextMonth(now));
    if (usage.stopped || usage.reviewReads >= usage.reviewCap) return this.rest('month', nextMonth(now), settings);
    if (this.atMonthlyReserve(usage)) return this.rest('monthly_reserve', nextMonth(now), settings);
    if ((await this.reads.get(`books:${utcDay(now)}`)).reads >= dayCap) return this.rest('day', nextDay(now), settings);

    const aiRest = await this.aiRestReason(now);
    if (aiRest) return this.rest(aiRest, Math.min(nextDay(now), now + HOUR_MS), undefined, await this.aiConfiguration());
    this.resumeOwn(now);
    return true;
  }

  private atMonthlyReserve({ reviewReads, reviewCap }: RedditReadStatus): boolean {
    return reviewReads >= reviewCap - redditReadsKeptForOpens(reviewCap);
  }

  private async aiConfiguration(): Promise<string | undefined> {
    const snapshot = await this.aiSettings.snapshot().catch(() => undefined);
    if (!snapshot) return undefined;
    const feature = snapshot.features['discover-opinions'];
    return JSON.stringify([snapshot.slots.fast, snapshot.budget.monthlyBudget, feature?.enabled, feature?.limits, feature?.monthlyBudget]);
  }

  private async aiRestReason(now: number): Promise<AiRest | undefined> {
    try {
      if (!(await this.feelAi.budgetLeft(now))) return 'ai_budget';
      if (!(await this.feelAi.underCap(now, true))) return 'ai_calls';
      if (!(await this.feelAi.serverChoice())) return 'ai_unavailable';
    } catch {
      return 'ai_unavailable';
    }
  }

  private rest(reason: RestReason, until: number, limits?: Limits, aiConfig?: string): false {
    if (!this.ownRest) {
      this.logger.log(`[discover.reddit_review_fill] [start] reason=${reason} - Background Reddit review lookups are resting`);
    }
    this.ownRest = { reason, since: this.ownRest?.since ?? Date.now(), until, limits, aiConfig };
    return false;
  }

  private resumeOwn(now: number): void {
    if (!this.ownRest) return;
    this.logger.log(
      `[discover.reddit_review_fill] [end] reason=${this.ownRest.reason} durationMs=${now - this.ownRest.since} - Background Reddit review lookups resumed`,
    );
    this.ownRest = undefined;
  }

  private async nextOwn(now: Date): Promise<ReviewBook | undefined> {
    let retry: ReviewBook | undefined;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await this.wanted.redditPage(PAGE_SIZE, offset, now);
      if (!page.length) return retry;
      const keyed = new Map<string, ReviewBook>();
      for (const book of page) {
        if (!authorToken(book.author)) continue;
        const key = reviewKey(book);
        if (!keyed.has(key)) keyed.set(key, book);
      }
      const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, [...keyed.keys()]);
      for (const [key, book] of keyed) {
        if (key === this.skippedOwn?.key && this.skippedOwn.until > now.getTime()) continue;
        const answer = answers.get(key);
        if (notDue(answer)) continue;
        if (!answer?.tries) return book;
        retry ??= book;
      }
      if (page.length < PAGE_SIZE) return retry;
    }
  }

  private readPauses(): Promise<Map<string, PauseValue>> {
    return this.cache.getMany<PauseValue>('feel', PAUSE, ['until', 'ai', 'month', 'credit']);
  }

  private async timedPause(now: number, pauses: ReadonlyMap<string, PauseValue>): Promise<TimedPause | undefined> {
    const until = Math.max(this.pausedUntil, Number(pauses.get('until') ?? 0));
    if (until > now) return { until };
    const shared = pauses.get('ai');
    const ai = [typeof shared === 'object' ? shared : undefined, this.aiPause].filter((pause) => pause && pause.until > now);
    if (!ai.length) return;
    const config = await this.aiConfiguration();
    return ai.find((pause) => config === undefined || pause?.aiConfig === config);
  }

  async lookup(book: ReviewBook, opened: boolean): Promise<Outcome> {
    const started = Date.now();
    const key = reviewKey(book);
    const lookup: Lookup = {
      run: { remaining: READS_PER_BOOK, rateLimited: false, reviews: true, backgroundReview: !opened, reviewBook: { key, cap: READS_PER_BOOK } },
      readLimit: READS_PER_BOOK,
      progressKey: key,
      commentIds: [],
      aiCalls: 0,
    };
    let outcome: Outcome = 'stopped';
    try {
      if (!this.reddit.enabled || !authorToken(book.author)) return outcome;
      if (this.lookingUp) return (outcome = 'busy');
      this.lookingUp = true;
      try {
        outcome = await this.withLookupLease(book, key, opened, lookup, started);
      } finally {
        this.lookingUp = false;
      }
    } catch (error) {
      this.lookupFailed(error, started, 'Could not lease the lookup or record the failed attempt');
      outcome = 'failed';
    } finally {
      if (outcome !== 'busy') {
        this.logger.log(
          `[discover.reddit_book_reviews] [end] durationMs=${Date.now() - started} reads=${lookup.readLimit - lookup.run.remaining} aiCalls=${lookup.aiCalls} threads=${lookup.progress?.threads.length ?? 0} comments=${lookup.commentIds.length} outcome="${sanitizeLogValue(outcome)}" - Reddit book review lookup completed`,
        );
      }
    }
    return outcome;
  }

  private async withLookupLease(book: ReviewBook, key: string, opened: boolean, lookup: Lookup, started: number): Promise<Outcome> {
    const now = new Date();
    const until = new Date(now.getTime() + LOOKUP_LEASE_MS);
    if (!(await this.cache.claimLease('feel', LEASE, key, now, until))) return 'busy';
    let saved: SavedAnswer | undefined | null = null;
    try {
      saved = await this.answer(key);
      if (saved && notDue(saved)) {
        await this.copyAnswer(book, saved);
        return 'not due';
      }
      if (await this.paused()) return 'stopped';

      const reservedKey = `${RESERVED_PREFIX}${key}`;
      const checkpoints = await this.cache.getMany<Progress>('feel', PROGRESS, [key, reservedKey]);
      for (const [progressKey, ttl] of [
        [reservedKey, RESERVED_PROGRESS_TTL_MS],
        [key, PROGRESS_TTL_MS],
      ] as const) {
        const progress = checkpoints.get(progressKey);
        if (progress?.version !== 1 || progress.at + ttl <= Date.now() || (saved?.tries === 0 && saved.at >= progress.at)) continue;
        if (progress.state !== 'ready' && !progress.threads.length && !progress.pending) continue;
        lookup.progress = { ...progress };
        lookup.progressKey = progressKey;
        if (progress.pending) lookup.readLimit = lookup.run.remaining = progress.pending.remaining;
        break;
      }
      const result = await this.readBook(book, key, opened, lookup);
      if (result === 'stopped') return result;
      await this.saveAnswer(key, saved, lookup, result, book);
      if (lookup.progress && (result !== 'failed' || !lookup.progress.threads.length)) await this.clearProgress(lookup.progressKey);
      return result;
    } catch (error) {
      this.lookupFailed(error, started, 'Could not read or save Reddit book reviews');
      if (lookup.progress?.threads.length || lookup.progress?.pending) {
        await this.saveProgress(lookup.progressKey, lookup.progress).catch((error: unknown) => {
          this.lookupFailed(error, started, 'Could not retain Reddit review progress');
        });
      }
      const previous = saved === null ? await this.answer(key) : saved;
      if (!notDue(previous)) await this.saveAnswer(key, previous, lookup, 'failed', book);
      return 'failed';
    } finally {
      await this.cache.releaseLease('feel', LEASE, key, until, new Date()).catch(() => undefined);
    }
  }

  private async readBook(book: ReviewBook, key: string, opened: boolean, lookup: Lookup): Promise<Finished | 'stopped'> {
    const match = reviewBook(lookup.progress?.source ?? book);
    if (!match.searchText) return 'nothing';
    if (lookup.progress && !lookup.progress.threads.length && !lookup.progress.pending) return 'nothing';

    const choice = await this.feelAi.serverChoice().catch(() => null);
    if (!choice) return this.pauseForHour();
    if (!(await this.feelAi.underCap(Date.now(), true).catch(() => false))) return this.pauseForHour('ai_calls');
    if (!lookup.progress || lookup.progress.pending) {
      const settings = await this.settings.read().catch(() => null);
      if (!settings) return this.pauseForHour('settings');
      lookup.run.dailyBookCap = settings.redditBooksPerDay - (opened ? 0 : BOOKS_KEPT_FOR_OPENS);
      if (lookup.run.dailyBookCap <= 0) return 'stopped';
      lookup.run.canSend = async () => !(await this.paused());
      const result = await this.fetchThreads(book, key, match, lookup, settings);
      if (result !== 'ready') return result;
    }
    if (await this.paused()) return 'stopped';
    return this.readOpinions(book, key, choice, lookup, match);
  }

  private async fetchThreads(
    book: ReviewBook,
    key: string,
    match: ReturnType<typeof reviewBook>,
    lookup: Lookup,
    settings: Limits,
  ): Promise<'ready' | Finished | 'stopped'> {
    const { run } = lookup;
    if (!lookup.progress) {
      lookup.progress = { version: 1, at: Date.now(), source: book, threads: [], state: 'reading' };
      await this.saveProgress(lookup.progressKey, lookup.progress);
    }
    const progress = lookup.progress;
    const pending = progress.pending;
    const targets = pending?.targets ?? (await this.searchReviewThreads(run, match));
    const threads = [...progress.threads];
    let failed = targets === null;
    let attemptedThread = false;
    let readAnnouncement = pending?.afterAnnouncement ?? false;
    delete progress.pending;

    if (targets) {
      for (const [index, { id, fallback }] of targets.entries()) {
        if (run.remaining <= 0 || (fallback && attemptedThread && !readAnnouncement)) break;
        attemptedThread = true;
        const remaining = run.remaining;
        const full = await this.reddit.thread(run, id);
        if (!full) {
          if (run.backgroundBlockedMonth || (pending && remaining === run.remaining && !run.bookBlocked)) {
            progress.pending = { targets: targets.slice(index), remaining: run.remaining, afterAnnouncement: readAnnouncement };
          }
          failed = true;
          break;
        }
        if (full === 'gone' || !match.scanTitle(full.post.title).readable) continue;
        readAnnouncement = isReviewAnnouncement(match.withoutNames(full.post.title));
        if (
          fallback &&
          ![full.post.title, full.post.body, ...full.comments.map(({ body }) => body)].some((text) => {
            const { author, series } = match.evidence(text);
            return author === 3 || series;
          })
        )
          continue;

        const comments = full.comments.filter(({ body }) => hasReviewWords(body));
        if (!comments.length) continue;
        threads.push({ post: full.post, comments });
        progress.threads = reviewExcerpts(threads);
        await this.saveProgress(lookup.progressKey, progress);
        if (!readAnnouncement && comments.filter(({ body }) => isLongReviewComment(body)).length >= 15) break;
      }
    }

    if (run.bookBlocked && !progress.threads.length) return 'failed';
    if (run.backgroundBlockedMonth && this.activeOwnLookup) {
      this.rest('monthly_reserve', nextMonth(Date.parse(run.backgroundBlockedMonth)), settings);
    }
    if (
      run.rateLimited ||
      run.unavailable ||
      run.blockedMonth ||
      run.backgroundBlockedMonth ||
      run.dailyBlocked ||
      run.queuePaused ||
      (!pending && !run.firstReadSent)
    ) {
      const result = await this.stopAfterRead(run);
      if (progress.pending) await this.keepPendingThreads(key, lookup, progress);
      else if (!progress.threads.length) await this.clearProgress(lookup.progressKey);
      else if (pending) await this.saveProgress(lookup.progressKey, progress);
      return result;
    }
    if (!progress.threads.length && failed) return 'failed';
    progress.state = 'ready';
    await this.saveProgress(lookup.progressKey, progress);
    return progress.threads.length ? 'ready' : 'nothing';
  }

  private async searchReviewThreads(run: RedditReadRun, match: ReturnType<typeof reviewBook>) {
    const candidates = await this.reddit.searchThreads(run, match.searchText, 25);
    return candidates && bestThreads(candidates, match).map(({ post, fallback }) => ({ id: post.id, fallback }));
  }

  private async keepPendingThreads(key: string, lookup: Lookup, progress: Progress): Promise<void> {
    const previousKey = lookup.progressKey;
    lookup.progressKey = `${RESERVED_PREFIX}${key}`;
    await this.saveProgress(lookup.progressKey, progress);
    if (previousKey !== lookup.progressKey) await this.clearProgress(previousKey);
  }

  private async stopAfterRead(run: RedditReadRun): Promise<'stopped'> {
    if (run.rateLimited || run.unavailable) return this.pauseForHour(run.rateLimited ? 'rate_limit' : 'settings');
    if (run.creditStopped && this.activeOwnLookup) this.rest('credit', nextMonth(Date.now()));
    if (run.blockedMonth) await this.cache.set('feel', PAUSE, run.creditStopped ? 'credit' : 'month', run.blockedMonth);
    return 'stopped';
  }

  private async paused(settings?: ReviewFetchSettings): Promise<boolean> {
    const now = Date.now();
    if (this.pausedUntil > now) return true;
    const pauses = await this.readPauses();
    const month = redditReadMonth(new Date(now));
    if (pauses.get('credit') === month || (await this.timedPause(now, pauses))) return true;
    if (pauses.get('month') !== month) return false;
    const { stopped, reviewReads, reviewCap } = await this.reddit.status(settings);
    return !!stopped || reviewReads >= reviewCap;
  }

  private async pauseForHour(reason: RestReason = 'ai_unavailable'): Promise<'stopped'> {
    const until = Date.now() + HOUR_MS;
    const aiConfig = reason === 'ai_unavailable' || reason === 'ai_budget' || reason === 'ai_calls' ? await this.aiConfiguration() : undefined;
    if (this.activeOwnLookup) this.rest(reason, until, undefined, aiConfig);
    if (aiConfig === undefined) {
      this.pausedUntil = until;
      await this.cache.set('feel', PAUSE, 'until', until);
    } else {
      this.aiPause = { until, aiConfig };
      await this.cache.set('feel', PAUSE, 'ai', this.aiPause);
    }
    return 'stopped';
  }

  private async saveProgress(key: string, progress: Progress): Promise<void> {
    await this.cache.set('feel', PROGRESS, key, {
      ...progress,
      source: storableBook(progress.source),
      threads: progress.threads.map(({ post, comments }) => ({
        post: { ...post, title: storable(post.title), body: storable(post.body) },
        comments: comments.map((comment) => ({ ...comment, body: storable(comment.body) })),
      })),
    } satisfies Progress);
  }

  private async clearProgress(key: string): Promise<void> {
    await this.cache.set('feel', PROGRESS, key, null).catch(() => undefined);
  }

  private async readOpinions(
    book: ReviewBook,
    key: string,
    choice: AiSlotChoice,
    lookup: Lookup,
    match: ReturnType<typeof reviewBook>,
  ): Promise<Finished | 'stopped'> {
    const progress = lookup.progress!;
    const { source } = progress;
    const threads = progress.threads.flatMap(({ post, comments }) => {
      if (!match.scanTitle(post.title).readable) return [];
      const eligible = comments.filter(({ body }) => hasReviewWords(body));
      return eligible.length ? [{ post, comments: eligible }] : [];
    });
    if (!threads.length) return 'nothing';
    const maxOutputTokens = Math.min(REVIEW_OUTPUT_TOKENS, choice.maxOutputTokens ?? REVIEW_OUTPUT_TOKENS);
    const shown = sampleReviewComments(threads, maxOutputTokens);
    const connection = await this.connections.getRow(choice.connectionId).catch(() => null);
    if (!connection) return this.pauseForHour();
    const now = Date.now();
    if (!(await this.feelAi.charge(now, true).catch(() => false))) return this.pauseForHour('ai_calls');
    // Let our deadline surface a timeout before the client's retry would hide its cause.
    const signal = AbortSignal.timeout(Math.max(1, Math.min(45_000, connection.timeoutMs - 1)));

    let comments: ReturnType<typeof reviewWords>;
    try {
      const { text } = await this.ai.complete({
        feature: 'discover-opinions',
        slot: 'fast',
        use: { ...choice, maxOutputTokens },
        maxOutputTokens,
        effort: 'none',
        signal,
        beforeSend: () => {
          if (lookup.aiCalls) return Promise.reject(new AiError('provider-down', 'Reddit book reviews use one AI attempt'));
          lookup.aiCalls += 1;
          return Promise.resolve();
        },
        system: REVIEW_PROMPT,
        user: `<thread>\n${promptJson({
          book: {
            title: source.title,
            author: source.author,
            ...(source.seriesName ? { series: source.seriesName } : {}),
            ...(match.volume !== null ? { volume: match.volume } : {}),
          },
          threads: threads.map(({ post: { id, title, body } }) => ({ id, title, body })),
          comments: [...shown].map(([id, { excerpt, thread }]) => ({ id, text: excerpt.text, threadId: thread.id })),
        })}\n</thread>`,
      });
      comments = reviewWords(text, shown, match);
    } catch (error) {
      if (!lookup.aiCalls) await this.feelAi.giveBack(now, true).catch(() => undefined);
      if (
        lookup.aiCalls &&
        ((signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError') ||
          (error instanceof AiError && error.details.failure === 'timeout'))
      ) {
        comments = null;
      } else if (isAiOutage(error) && !(error instanceof AiError && error.code === 'budget')) {
        const outages = (progress.outages ?? 0) + 1;
        if (outages < 2 || !(await this.hasNextBook(key))) {
          progress.outages = outages;
          await this.saveProgress(lookup.progressKey, progress);
          return this.pauseForHour();
        }
        comments = null;
      } else {
        if (error instanceof AiError && error.code === 'budget') return this.pauseForHour('ai_budget');
        if (!lookup.aiCalls || (error instanceof AiError && error.code === 'cancelled')) return this.pauseForHour();
        comments = null;
      }
    }
    if (progress.outages) {
      delete progress.outages;
      await this.saveProgress(lookup.progressKey, progress);
    }
    if (!comments) return 'failed';
    await addThreadWords(this.cache, new Map([[writtenReviewKey(source), comments]]));
    lookup.commentIds = comments.map(({ id }) => id);
    await this.copyAnswer(book, { source, commentIds: lookup.commentIds });
    return comments.length ? 'done' : 'nothing';
  }

  private answer(key: string): Promise<SavedAnswer | undefined> {
    return this.cache.get<SavedAnswer>('feel', DOMAIN, key);
  }

  private async saveAnswer(key: string, saved: SavedAnswer | undefined, lookup: Lookup, outcome: Finished, book: ReviewBook): Promise<void> {
    const at = Date.now();
    const tries = outcome === 'failed' ? 1 + (saved?.version === 1 && Number.isSafeInteger(saved.tries) && saved.tries >= 0 ? saved.tries : 0) : 0;
    const days = outcome === 'failed' ? FAILED_DAYS[Math.min(tries, FAILED_DAYS.length) - 1] : 30;
    await this.cache.set('feel', DOMAIN, key, {
      version: 1,
      at,
      comments: outcome === 'done' ? lookup.commentIds.length : 0,
      threads: lookup.progress?.threads.map(({ post }) => post.id) ?? [],
      tries,
      retryAt: at + days * DAY_MS,
      source: storableBook(lookup.progress?.source ?? book),
      commentIds: outcome === 'done' ? lookup.commentIds : [],
    } satisfies SavedAnswer);
  }

  private async copyAnswer(book: ReviewBook, answer: Pick<SavedAnswer, 'source' | 'commentIds'>): Promise<void> {
    if (!answer.source || !answer.commentIds?.length || !editionsAgree(answer.source, book)) return;
    await copyThreadWords(this.cache, writtenReviewKey(answer.source), writtenReviewKey(book), answer.commentIds);
  }

  private async enqueue(key: string, book: ReviewBook): Promise<void> {
    const added = await withRedditWriteLease(this.cache, WAITING, async () => {
      const saved = await this.answer(key);
      if (saved && notDue(saved)) {
        await this.copyAnswer(book, saved);
        return false;
      }
      const queued = (await this.waiting.list()).find((waiting) => queuedKey(waiting) === key) as QueuedReviewBook | undefined;
      if (queued) {
        const titles = queued.reviewTitles ?? [queued.title];
        if (!titles.includes(book.title) && titles.length < MAX_TITLE_ALIASES) {
          const merged = { ...queued, reviewTitles: [...titles, book.title] };
          await this.waiting.add([merged]);
        }
        return false;
      }
      const next: QueuedReviewBook = {
        title: book.title,
        authors: [book.author],
        seriesName: book.seriesName,
        description: null,
        audibleId: null,
        genres: [],
      };
      await this.waiting.add([next]);
      return true;
    });
    if (added) this.resume();
  }

  private async drain(timer: boolean): Promise<void> {
    this.wakeRequested = false;
    const started = Date.now();
    const waitingAtTick = timer ? await this.waiting.list() : undefined;
    if (started >= this.nextPruneAt) await this.pruneProgress(started);
    if (waitingAtTick?.length === 0) return;
    const settings = await this.settings.read();
    const { redditBooksPerDay } = settings;
    if (redditBooksPerDay === 0 || (await this.reads.get(`books:${utcDay(started)}`)).reads >= redditBooksPerDay) return;
    if (await this.paused(settings)) return;
    const waiting = waitingAtTick ?? (await this.waiting.list());
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, waiting.map(queuedKey));
    const skip = new Set([...answers].filter(([, answer]) => answer.tries > 0 && notDue(answer)).map(([key]) => key));
    for (;;) {
      const next = (await this.waiting.list()).find((item) => !skip.has(queuedKey(item)));
      if (!next) return;
      const key = queuedKey(next);
      const book = queuedReference(next);
      const outcome = await this.lookup(book, true);
      if (outcome === 'stopped') return;
      if (outcome === 'busy' && this.activeOwnLookup) {
        this.wakeRequested = true;
        return;
      }
      skip.add(key);
      if (outcome === 'busy' || outcome === 'failed') continue;
      await this.removeFinished(book, key);
    }
  }

  private async pruneProgress(now: number): Promise<void> {
    this.nextPruneAt = now + HOUR_MS;
    await this.reads
      .pruneReviewProgress(new Date(now - PROGRESS_TTL_MS), new Date(now - RESERVED_PROGRESS_TTL_MS))
      .catch(() => this.queueFailed('prune', now));
  }

  private lookupFailed(error: unknown, started: number, message: string): void {
    const errorClass = error instanceof Error ? error.constructor.name : 'Unknown';
    // Store errors can include SQL parameters with full review text.
    this.logger.warn(
      `[discover.reddit_book_reviews] [fail] durationMs=${Date.now() - started} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - Reddit book review lookup failed`,
    );
  }

  private async hasNextBook(key?: string): Promise<boolean> {
    const keys = (await this.waiting.list()).map(queuedKey).filter((next) => next !== key);
    if (!keys.length) return false;
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, keys);
    return keys.some((next) => !notDue(answers.get(next)));
  }

  private async removeFinished(book: ReviewBook, key: string): Promise<void> {
    await withRedditWriteLease(this.cache, WAITING, async () => {
      const answer = await this.answer(key);
      if (!answer || answer.tries > 0) return;
      const current = (await this.waiting.list()).find((item) => queuedKey(item) === key) as QueuedReviewBook | undefined;
      for (const title of current?.reviewTitles ?? []) await this.copyAnswer({ ...book, title }, answer);
      await this.waiting.remove(new Set([key]));
    });
  }

  private queueFailed(operation: 'add' | 'resume' | 'prune', started: number): void {
    this.logger.warn(
      `[discover.reddit_book_review_queue] [fail] operation=${operation} durationMs=${Date.now() - started} errorClass=Error error="queue unavailable" - Reddit book review queue could not be updated`,
    );
  }
}

function nextDay(now: number): number {
  const day = new Date(now);
  return day.setUTCHours(24, 0, 0, 0);
}

function nextMonth(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

function sameLimits(a: Limits, b: Limits): boolean {
  return a.redditBooksPerDay === b.redditBooksPerDay && a.redditReadsPerMonth === b.redditReadsPerMonth;
}

function storableBook(book: ReviewBook): ReviewBook {
  return {
    title: storable(book.title),
    author: storable(book.author),
    seriesName: book.seriesName == null ? book.seriesName : storable(book.seriesName),
  };
}

function queuedReference({ title, authors, seriesName }: QueuedReviewBook): ReviewBook {
  return { title, author: authors[0] ?? '', seriesName };
}

function queuedKey(book: QueuedFeelBook): string {
  return reviewKey(queuedReference(book));
}

function notDue(answer: SavedAnswer | undefined): boolean {
  return answer?.version === 1 && Number.isFinite(answer.retryAt) && answer.retryAt > Date.now();
}

function editionsAgree(source: ReviewBook, target: ReviewBook): boolean {
  return reviewKey(source) === reviewKey(target);
}

function bestThreads(candidates: RedditThread[], match: ReturnType<typeof reviewBook>) {
  const readable = candidates.flatMap((post) => {
    if ((post.commentCount ?? 0) < 3) return [];
    const title = match.scanTitle(post.title);
    if (!title.readable) return [];
    const { author, series } = match.evidence(`${post.title}\n${post.body}`);
    const fallback = author !== 3 && !series && !title.strong;
    const remainder = match.withoutNames(post.title);
    return [
      {
        post,
        author,
        strong: title.strong,
        fallback,
        rank: reviewThreadRank(remainder),
        focused: isFocusedReviewTitle(remainder, match.withoutCredits(remainder)),
      },
    ];
  });
  readable.sort(
    (a, b) =>
      Number(a.fallback) - Number(b.fallback) ||
      a.rank - b.rank ||
      Number(b.focused) - Number(a.focused) ||
      (a.fallback ? 0 : b.author - a.author || Number(b.strong) - Number(a.strong)) ||
      (b.post.commentCount ?? 0) - (a.post.commentCount ?? 0) ||
      b.post.score - a.post.score,
  );
  const seen = new Set<string>();
  return readable.filter(({ post }) => !seen.has(post.id) && seen.add(post.id));
}
