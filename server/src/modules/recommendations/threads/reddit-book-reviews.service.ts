import { createHash } from 'node:crypto';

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
import { MAX_WAITING_BOOKS, WaitingBooks } from '../feel/waiting-books';
import { authorToken } from '../pipeline/work-identity';
import { ReviewFetchSettingsService, type ReviewFetchSettings } from '../reviews/review-fetch-settings.service';
import { ReviewWantedRepository, type LibraryPlace } from '../reviews/review-wanted.repository';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import { RedditClient, redditReadsKeptForOpens, type RedditReadFailure, type RedditReadRun, type RedditReadStatus } from './reddit.client';
import {
  REDDIT_RESERVED_PROGRESS_PREFIX as RESERVED_PREFIX,
  REDDIT_REVIEW_PROGRESS as PROGRESS,
  redditReadMonth,
  RedditReadsRepository,
} from './reddit-reads.repository';
import { reviewBook, reviewKey, writtenReviewKey, type ReviewBook } from './reddit-review-book';
import { REVIEW_OUTPUT_TOKENS, REVIEW_PROMPT, reviewExcerpts, reviewWords, sampleReviewComments } from './reddit-review-extraction';
import {
  answerDue,
  appendRetryTargets,
  BACKGROUND_THREADS,
  canReadTarget,
  DAY_MS,
  finishReviewAnswer,
  goodTarget,
  HOUR_MS,
  keepForRetry,
  matchReadThread,
  MAX_OPEN_THREADS,
  notDue,
  rankedReviewTargets,
  readCap,
  remainingTargets,
  reviewFinished,
  reviewThreadBatch,
  savedReviewTargets,
  unfinishedDueAt,
  unreadReviewTargets,
  type ReviewProgress,
  type ReviewTarget,
  type SavedAnswer,
} from './reddit-review-lookup';
import { hasReviewWords, isLongReviewComment } from './reddit-review-sampling';
import { promptJson } from './reddit-thread-extraction';
import { addThreadWords, copyThreadWords, withRedditWriteLease } from './thread-words';

const DOMAIN = 'reddit-book-reviews';
const WAITING = 'reddit-book-reviews-waiting';
const UNFINISHED = 'reddit-book-reviews-unfinished';
const LEASE = 'reddit-book-reviews-lease';
const FILL_LEASE = 'reddit-book-reviews-fill';
const FILL_GAP_MS = 2_000;
const PAGE_SIZE = 200;
const HELD_PAGE_SIZE = 20;
const PAUSE = 'reddit-book-reviews-pause';
const BOOKS_KEPT_FOR_OPENS = 5;
const SOURCE = 'reads';
const REFUSED = 'reddit-book-reviews-refused';
const REFUSALS_TO_SKIP = 3;
const FAILED_BOOKS_TO_REST = 3;
const PAGES_PER_TURN = 10;
/** More than a day can look up. The next walk finds what is behind them. */
const CHANGED_PER_TURN = 600;
const LOOKUP_LEASE_MS = 10 * 60_000;
const PROGRESS_TTL_MS = 38 * DAY_MS;
const MAX_TITLE_ALIASES = 8;

type AiRest = 'ai_calls' | 'ai_budget' | 'ai_unavailable';
type RestReason = AiRest | 'no_key' | 'credit' | 'cooldown' | 'rate_limit' | 'month' | 'monthly_reserve' | 'day' | 'settings' | 'taste_settings';
type Limits = Pick<ReviewFetchSettings, 'redditBooksPerDay' | 'redditReadsPerMonth'>;
type Rest = { reason: RestReason; since: number; until: number; limits?: Limits; aiConfig?: string };
type TimedPause = { until: number; aiConfig?: string };
type PauseValue = number | string | TimedPause | SourceState;
type BackgroundStatus = DiscoverReviewFetching['reddit']['background'];

type Outcome = 'done' | 'nothing' | 'failed' | 'stopped' | 'not due' | 'busy';
type Finished = 'done' | 'nothing' | 'failed';
type QueuedReviewBook = QueuedFeelBook & { seriesName?: string | null; reviewTitles?: string[] };
type UnfinishedBook = QueuedReviewBook & { dueAt: number };

type ReadKind = 'search' | 'thread';
/** Books in a row whose read of this kind got no answer. `until` stays until such a read is answered: after it, one read tests the source. */
type ReadState = { books: string[]; until?: number };
type SourceState = Record<ReadKind, ReadState>;
type LookupFailure = RedditReadFailure | 'ai';
type Refusals = { times: number; at: number };
/** A read that Reddit answered, or its `failure`. */
export type RedditRead = { kind: ReadKind; id: string; failure?: RedditReadFailure };
type RankedTurn = { book?: ReviewBook; searching?: boolean; until?: number };
/** An offset in the ranking, an offset in what changed since the walk began, or a place in the whole library. */
type WalkPlace = number | { changed: number } | { after?: LibraryPlace };
type RankedPage = { untried?: ReviewBook; unfinished?: ReviewBook; refresh?: ReviewBook; next?: WalkPlace };
type RankedWalk = { now: Date; listed: ReadonlySet<string>; pages: Map<string, RankedPage>; rankedOnly: boolean };

type ThreadBatch = ReturnType<typeof reviewThreadBatch> & { failed: boolean };

interface Lookup {
  run: RedditReadRun;
  readLimit: number;
  spent: number;
  progressKey: string;
  progress?: ReviewProgress;
  opened: boolean;
  topUp?: SavedAnswer;
  savedTargets?: ReviewTarget[];
  interrupted?: boolean;
  retrySource?: ReviewBook;
  cappedUntil?: number;
  source?: SourceState;
  sourceFailed?: boolean;
  failure?: LookupFailure;
  commentIds: string[];
  aiCalls: number;
}

@Injectable()
export class RedditBookReviewsService {
  /** Told a short code when a lookup or a probe of the source fails. */
  onLookupFailed?: (reason: LookupFailure) => void;
  /** Told about each read sent, except one refused for the key or the credit. */
  onRead?: (read: RedditRead) => void;
  private readonly logger = new Logger(RedditBookReviewsService.name);
  private threadAnsweredAt = 0;
  private readonly waiting: WaitingBooks;
  private readonly unfinished: WaitingBooks;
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
  private heldAfter = '';
  private skippedOwn?: { key: string; until: number };
  private lastTurnWasRetry = false;
  // Found again each day, as books change place in the ranking.
  private place: { day: string; since?: Date; untried: WalkPlace; refresh: WalkPlace } = { day: '', untried: 0, refresh: 0 };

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
    this.unfinished = new WaitingBooks(cache, UNFINISHED, queuedKey);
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
      const canRead = await this.canFillOwn(started);
      if (!canRead && !this.ownRestAllowsLabelling()) return;
      if (this.draining) await this.draining;
      if (await this.yieldToOpens(!canRead)) return;

      const now = new Date();
      const held = await this.nextHeldOwn(now.getTime());
      const counted = canRead || held ? undefined : await this.nextCountedRetry(now.getTime());
      if (!canRead && ((!held && !counted) || (await this.aiRestReason(now.getTime())))) return;
      const lease = new Date(now.getTime() + LOOKUP_LEASE_MS);
      if (!(await this.cache.claimLease('feel', FILL_LEASE, 'turn', now, lease))) return;
      try {
        const turn = held || counted ? { book: held ?? counted } : await this.nextOwn(now);
        const { book } = turn;
        if (!book) {
          if (!turn.searching) this.ownEmptyUntil = Math.min(await this.nextWake(now.getTime()), turn.until ?? Infinity);
          return;
        }
        if (!(await this.tastes.matchModel()) || (await this.yieldToOpens(!canRead))) return;
        this.activeOwnLookup = true;
        const outcome = await this.lookup(book, false, held !== undefined).catch((error: unknown) => {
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

  private async yieldToOpens(labelOnly: boolean): Promise<boolean> {
    if (this.lookingUp || this.draining || this.opening.size) return true;
    if (await this.hasNextBook(undefined, labelOnly)) {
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
    if (dayCap <= 0) return this.rest('day', nextDay(now), settings);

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

  private ownRestAllowsLabelling(): boolean {
    const reason = this.ownRest?.reason;
    return (
      reason === 'month' ||
      reason === 'credit' ||
      reason === 'monthly_reserve' ||
      reason === 'day' ||
      reason === 'cooldown' ||
      reason === 'rate_limit' ||
      reason === 'settings'
    );
  }

  private async nextHeldOwn(now: number): Promise<ReviewBook | undefined> {
    if (await this.aiCooldown(now, await this.readPauses())) return;
    const keys = await this.cache.keysAfter('feel', PROGRESS, this.heldAfter, HELD_PAGE_SIZE);
    const checkpoints = await this.cache.getMany<ReviewProgress>('feel', PROGRESS, keys);
    const candidates = keys.flatMap((key) => {
      const progress = checkpoints.get(key);
      if (!liveProgress(progress, now) || !progress.threads.length) return [];
      const bookKey = reviewKey(progress.source);
      return bookKey === this.skippedOwn?.key && this.skippedOwn.until > now ? [] : [{ key, bookKey, book: progress.source }];
    });
    if (!candidates.length) {
      this.heldAfter = keys.length === HELD_PAGE_SIZE ? keys.at(-1)! : '';
      return;
    }
    const bookKeys = candidates.map(({ bookKey }) => bookKey);
    const held = await this.keysHoldingThreads(bookKeys, await this.cache.getMany<SavedAnswer>('feel', DOMAIN, bookKeys), false);
    const next = candidates.find(({ bookKey }) => held.has(bookKey));
    this.heldAfter = next?.key ?? (keys.length === HELD_PAGE_SIZE ? keys.at(-1)! : '');
    return next?.book;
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

  /** The daily limit counts books, so a retry of a book already counted today is still allowed. */
  private async nextCountedRetry(now: number): Promise<ReviewBook | undefined> {
    const limits = this.ownRest?.reason === 'day' ? this.ownRest.limits : undefined;
    if (!limits || limits.redditBooksPerDay <= BOOKS_KEPT_FOR_OPENS) return;
    const { book } = await this.nextRetry(now, sourceState(await this.readPauses()), true);
    if (!book || (await this.timedPause(now, await this.readPauses()))) return;
    const usage = await this.reddit.status(limits);
    return usage.stopped || this.atMonthlyReserve(usage) ? undefined : book;
  }

  private async nextWake(now: number): Promise<number> {
    const dates = ((await this.unfinished.list()) as UnfinishedBook[]).map(({ dueAt }) => dueAt).filter((dueAt) => dueAt > now);
    return Math.min(now + HOUR_MS, ...dates);
  }

  /** With threads failing, a known target tests them in one read. With searches resting, only books that need none can go on. */
  private async nextRetry(now: number, source: SourceState, countedToday = false): Promise<{ book?: ReviewBook; known?: boolean }> {
    const searchRests = resting(source.search, now);
    if (source.thread.until !== undefined || searchRests) {
      const suspects = new Set(source.thread.until === undefined ? [] : source.thread.books);
      const book =
        (await this.nextUnfinished(now, countedToday, suspects)) ??
        (suspects.size ? await this.nextUnfinished(now, countedToday, new Set()) : undefined);
      if (book || searchRests) return { book, known: !!book };
    }
    return { book: await this.nextUnfinished(now, countedToday) };
  }

  /** With `knownExcept`, only books that need no search and are not in it. */
  private async nextUnfinished(now: number, countedToday: boolean, knownExcept?: ReadonlySet<string>): Promise<ReviewBook | undefined> {
    const due = ((await this.unfinished.list()) as UnfinishedBook[])
      .filter((entry) => entry.dueAt <= now && !(queuedKey(entry) === this.skippedOwn?.key && this.skippedOwn.until > now))
      .sort((a, b) => a.dueAt - b.dueAt);
    const counted = countedToday && due.length ? await this.reads.booksReadSince(due.map(queuedKey), startOfDay(now)) : undefined;
    const known = knownExcept && (await this.keysWithTargets(due.map(queuedKey), false));
    for (const entry of due) {
      if (counted && !counted.has(queuedKey(entry))) continue;
      if (known && (!known.has(queuedKey(entry)) || knownExcept.has(queuedKey(entry)))) continue;
      const key = queuedKey(entry);
      const answer = await this.answer(key);
      if (answerDue(answer, false, now)) return queuedReference(entry);
      // The process stopped between saving the answer and updating this entry.
      await this.trackUnfinished(key, queuedReference(entry), answer);
    }
  }

  private async trackUnfinished(key: string, book: ReviewBook, answer: SavedAnswer | undefined): Promise<void> {
    const listed = ((await this.unfinished.list()) as UnfinishedBook[]).find((entry) => queuedKey(entry) === key);
    const dueAt = answer ? unfinishedDueAt(answer) : (listed?.dueAt ?? Date.now());
    if (dueAt === undefined) {
      // A refresh that was stopped keeps its entry until it gets through.
      if (listed && !answerDue(answer, false)) await this.unfinished.remove(new Set([key]));
    } else if (listed?.dueAt !== dueAt) {
      await this.unfinished.add([{ ...queuedEntry(book), dueAt } as UnfinishedBook]);
    }
  }

  /** Due retries and untried books take turns. Refreshes get the turns that are left. */
  private async nextOwn(now: Date): Promise<RankedTurn> {
    const day = utcDay(now.getTime());
    if (this.place.day !== day) this.place = { day, since: now, untried: 0, refresh: 0 };
    const listed = (await this.unfinished.list()).map(queuedKey);
    const source = sourceState(await this.readPauses());
    const { book: retry, known } = await this.nextRetry(now.getTime(), source);
    if (resting(source.search, now.getTime())) return retry ? this.retryTurn(retry) : { until: source.search.until };
    const suspects = failedInARow(source);
    const preferRetry = known || (suspects.length ? !!retry && !suspects.includes(reviewKey(retry)) : !this.lastTurnWasRetry);
    if (retry && preferRetry) return this.retryTurn(retry);

    const rankedOnly = atRankedReserve(await this.reddit.status(await this.settings.read()));
    const walk: RankedWalk = { now, listed: new Set(listed), pages: new Map(), rankedOnly };
    const { untried, unlisted, complete } = await this.nextUntried(walk, preferRetry);
    if (unlisted && (preferRetry || !(untried || retry))) return this.retryTurn(unlisted);
    if (untried) {
      this.lastTurnWasRetry = false;
      return { book: untried };
    }
    if (retry) return this.retryTurn(retry);
    if (!complete) return { searching: true };
    return rankedOnly ? {} : this.nextRefresh(walk);
  }

  private retryTurn(book: ReviewBook): RankedTurn {
    this.lastTurnWasRetry = true;
    return { book };
  }

  /** Looks at the first page and at what changed since the walk began, then goes on from the page where the last untried book was. */
  private async nextUntried(walk: RankedWalk, preferRetry: boolean): Promise<{ untried?: ReviewBook; unlisted?: ReviewBook; complete?: boolean }> {
    let unlisted: ReviewBook | undefined;
    const resumed = this.place.untried !== 0;
    for (let at: WalkPlace = 0; ;) {
      if (walk.rankedOnly && typeof at === 'object' && !('changed' in at)) return { unlisted, complete: true };
      const page = await this.rankedPage(at, walk);
      unlisted ??= page?.unfinished;
      if (!page || page.untried || (unlisted && preferRetry)) return { untried: page?.untried, unlisted };
      if (resumed && at === 0) at = { changed: 0 };
      else if (typeof at === 'object' && 'changed' in at) at = page.next ?? this.place.untried;
      else if (page.next === undefined) return { unlisted, complete: true };
      else {
        at = page.next;
        // An older unfinished row is only found by this walk, so the place stays before it.
        if (!unlisted) this.place.untried = at;
      }
    }
  }

  private async nextRefresh(walk: RankedWalk): Promise<RankedTurn> {
    for (;;) {
      const page = await this.rankedPage(this.place.refresh, walk);
      if (!page) return { searching: true };
      if (page.refresh || page.next === undefined) return { book: page.refresh };
      this.place.refresh = page.next;
    }
  }

  /** Nothing once this turn has read its share of pages. */
  private async rankedPage(place: WalkPlace, { now, listed, pages }: RankedWalk): Promise<RankedPage | undefined> {
    const id = JSON.stringify(place);
    const known = pages.get(id);
    if (known || pages.size >= PAGES_PER_TURN) return known;
    const { books, next } = await this.readPage(place, now);
    const keyed = new Map<string, ReviewBook>();
    for (const book of books) {
      if (!authorToken(book.author)) continue;
      const key = reviewKey(book);
      if (!keyed.has(key)) keyed.set(key, book);
    }
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, [...keyed.keys()]);
    const page: RankedPage = { next };
    for (const [key, book] of keyed) {
      if (listed.has(key) || (key === this.skippedOwn?.key && this.skippedOwn.until > now.getTime())) continue;
      const answer = answers.get(key);
      if (!answer) page.untried ??= book;
      else if (!answerDue(answer, false, now.getTime())) continue;
      else if (unfinishedDueAt(answer) !== undefined) page.unfinished ??= book;
      else page.refresh ??= book;
    }
    pages.set(id, page);
    return page;
  }

  /** The ranked books come first, then every older book in the library. Those looked up by then have an answer and are passed over. */
  private async readPage(place: WalkPlace, now: Date): Promise<{ books: ReviewBook[]; next?: WalkPlace }> {
    if (typeof place === 'number') {
      const books = await this.wanted.redditPage(PAGE_SIZE, place, now);
      return { books, next: books.length >= PAGE_SIZE ? place + PAGE_SIZE : {} };
    }
    if ('changed' in place) {
      const books = await this.wanted.redditPage(PAGE_SIZE, place.changed, now, this.place.since);
      const changed = place.changed + PAGE_SIZE;
      return { books, next: books.length >= PAGE_SIZE && changed < CHANGED_PER_TURN ? { changed } : undefined };
    }
    const { books, next } = await this.wanted.redditLibraryPage(PAGE_SIZE, now, place.after);
    return { books, next: next && { after: next } };
  }

  private readPauses(): Promise<Map<string, PauseValue>> {
    return this.cache.getMany<PauseValue>('feel', PAUSE, ['until', 'ai', 'month', 'credit', SOURCE]);
  }

  private async timedPause(now: number, pauses: ReadonlyMap<string, PauseValue>): Promise<TimedPause | undefined> {
    const until = Math.max(this.pausedUntil, Number(pauses.get('until') ?? 0));
    if (until > now) return { until };
    return this.aiCooldown(now, pauses);
  }

  private async aiCooldown(now: number, pauses: ReadonlyMap<string, PauseValue>): Promise<TimedPause | undefined> {
    const shared = pauses.get('ai');
    const ai = [typeof shared === 'object' && 'until' in shared ? shared : undefined, this.aiPause].filter((pause) => pause && pause.until > now);
    if (!ai.length) return;
    const config = await this.aiConfiguration();
    return ai.find((pause) => config === undefined || pause?.aiConfig === undefined || pause.aiConfig === config);
  }

  async lookup(book: ReviewBook, opened: boolean, labelOnly = false): Promise<Outcome> {
    const started = Date.now();
    const key = reviewKey(book);
    const cap = readCap(opened);
    const lookup: Lookup = {
      run: { remaining: cap, rateLimited: false, reviews: true, backgroundReview: !opened, reviewBook: { key, cap } },
      readLimit: cap,
      spent: 0,
      opened,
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
        outcome = await this.withLookupLease(book, key, opened, lookup, started, labelOnly);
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
    if (outcome === 'failed' || lookup.run.rateLimited || lookup.sourceFailed) this.onLookupFailed?.(lookup.failure ?? lookup.run.failure ?? 'other');
    return outcome;
  }

  private async withLookupLease(
    book: ReviewBook,
    key: string,
    opened: boolean,
    lookup: Lookup,
    started: number,
    labelOnly: boolean,
  ): Promise<Outcome> {
    const now = new Date();
    const until = new Date(now.getTime() + LOOKUP_LEASE_MS);
    if (!(await this.cache.claimLease('feel', LEASE, key, now, until))) return 'busy';
    let saved: SavedAnswer | undefined;
    let due: ReturnType<typeof answerDue>;
    try {
      saved = await this.answer(key);
      const first = answerDue(saved, opened);
      if (!first && saved) {
        await this.copyAnswer(book, saved);
        return 'not due';
      }
      // Only the checkpoint can tell a refresh from a label still owed, so a failed read of it must not replace the answer.
      if (first !== 'refresh' || !saved) planLookup(lookup, saved, (due = first));
      const checkpoints = await this.cache.getMany<ReviewProgress>('feel', PROGRESS, [key, `${RESERVED_PREFIX}${key}`]);
      const work = dueWork(checkpoints, key, saved, opened, now.getTime());
      planLookup(lookup, saved, (due = work.due));
      if (lookup.topUp) await this.copyAnswer(book, lookup.topUp);

      if (work.checkpoint) {
        const [progressKey, progress] = work.checkpoint;
        lookup.progress = { ...progress };
        lookup.progressKey = progressKey;
        lookup.opened = opened && progress.opened !== undefined;
        if (progress.pending) {
          lookup.spent = Math.max(progress.pending.spent ?? 0, readCap(progress.opened === true) - progress.pending.remaining);
          lookup.readLimit = lookup.run.remaining = Math.max(0, readCap(lookup.opened) - lookup.spent);
        }
      }
      if (labelOnly && !lookup.progress?.threads.length) return 'stopped';
      const noTargets = lookup.savedTargets?.length === 0 || (lookup.topUp?.threads.length ?? 0) >= MAX_OPEN_THREADS;
      if (noTargets && !lookup.progress) {
        await this.saveAnswer(key, saved, lookup, 'nothing', book);
        if ([...checkpoints.values()].some(Boolean)) await this.clearProgress(key);
        return 'nothing';
      }
      const pauses = await this.readPauses();
      if (await this.aiCooldown(Date.now(), pauses)) return 'stopped';
      const redditPaused = labelOnly || (await this.redditPaused(pauses));
      if (redditPaused && !lookup.progress?.threads.length) return 'stopped';
      // Listed before any read, so a crash cannot lose a book the ranked list does not hold.
      await this.trackUnfinished(key, book, undefined);
      const result = await this.readBook(book, key, lookup, redditPaused);
      if (result === 'stopped') {
        const progress = lookup.progress;
        const stoppedTopUp = lookup.topUp && stoppedRead(lookup.run) && progress?.pending?.targets;
        if (!progress?.threads.length && (lookup.cappedUntil !== undefined || stoppedTopUp)) {
          await this.saveAnswer(key, saved, lookup, 'nothing', book);
          if (lookup.topUp?.comments) return 'nothing';
        } else if (due !== 'refresh' && saved && (progress?.next || progress?.threads.length)) {
          // The answer must show what is left: the background reads its date there, and the checkpoint can expire.
          const held = progress.threads.map(({ post }) => post.id);
          const left = remainingTargets(progress, lookup.savedTargets, held, saved.threads);
          await this.cache.set('feel', DOMAIN, key, { ...saved, ...left, interrupted: true });
        }
        return result;
      }
      await this.saveAnswer(key, saved, lookup, result, book);
      if (result === 'failed' && lookup.progress?.threads.length) await this.saveProgress(lookup.progressKey, lookup.progress);
      if (lookup.progress && (result !== 'failed' || (!lookup.progress.threads.length && !lookup.progress.pending))) {
        await this.clearProgress(key);
      }
      return result;
    } catch (error) {
      this.lookupFailed(error, started, 'Could not read or save Reddit book reviews');
      if (lookup.progress?.threads.length || lookup.progress?.pending) {
        await this.saveProgress(lookup.progressKey, lookup.progress).catch((error: unknown) => {
          this.lookupFailed(error, started, 'Could not retain Reddit review progress');
        });
      } else if (lookup.progress) {
        await this.clearProgress(key);
      }
      if (due) await this.saveAnswer(key, saved, lookup, 'failed', book);
      return 'failed';
    } finally {
      await this.updateUnfinished(key, book, started);
      await this.cache.releaseLease('feel', LEASE, key, until, new Date()).catch(() => undefined);
    }
  }

  private async readBook(book: ReviewBook, key: string, lookup: Lookup, redditPaused: boolean): Promise<Finished | 'stopped'> {
    const match = reviewBook(lookup.progress?.source ?? lookup.retrySource ?? book);
    if (!match.searchText) return 'nothing';
    const progress = lookup.progress;
    const readKnownTargets = progress && !progress.threads.length && !progress.pending && !!progress.next?.length;
    if (progress && !progress.threads.length && !progress.pending && !readKnownTargets) return 'nothing';

    const choice = await this.feelAi.serverChoice().catch(() => null);
    if (!choice) return this.pauseForHour();
    if (!(await this.feelAi.underCap(Date.now(), true).catch(() => false))) return this.pauseForHour('ai_calls');
    if (
      !redditPaused &&
      (!progress || readKnownTargets || (progress.pending && (progress.state === 'reading' || (lookup.opened && progress.opened === false))))
    ) {
      const settings = await this.settings.read().catch(() => null);
      if (!settings) {
        await this.pauseForHour('settings');
        if (!progress?.threads.length) return 'stopped';
      } else {
        lookup.run.dailyBookCap = settings.redditBooksPerDay - (lookup.run.backgroundReview ? BOOKS_KEPT_FOR_OPENS : 0);
        if (lookup.run.dailyBookCap <= 0) {
          if (!progress?.threads.length) return 'stopped';
        } else {
          lookup.run.canSend = async () => {
            const pauses = await this.readPauses();
            return !(await this.redditPaused(pauses)) && !(await this.aiCooldown(Date.now(), pauses));
          };
          const result = await this.fetchThreads(book, key, match, lookup, settings);
          if (result !== 'ready') return result;
        }
      }
    }
    if (await this.aiCooldown(Date.now(), await this.readPauses())) return 'stopped';
    return this.readOpinions(book, key, choice, lookup, match);
  }

  private async fetchThreads(
    book: ReviewBook,
    key: string,
    match: ReturnType<typeof reviewBook>,
    lookup: Lookup,
    settings: Limits,
  ): Promise<'ready' | Finished | 'stopped'> {
    lookup.source = sourceState(await this.readPauses());
    const { run } = lookup;
    const batch = await this.prepareThreadBatch(book, key, match, lookup);
    const threadLimit = lookup.opened ? MAX_OPEN_THREADS : Math.min(MAX_OPEN_THREADS, (lookup.topUp?.threads.length ?? 0) + BACKGROUND_THREADS);
    for (const [index, target] of batch.candidates.entries()) {
      if (batch.keptIds.size >= threadLimit) break;
      const readable = target.retry
        ? !batch.progress.keptGood
        : canReadTarget(target, batch.attempts, batch.afterAnnouncement, batch.hasSavedThreads);
      if (readable && lookup.run.remaining <= 0) {
        batch.unread = [keepForRetry(target), ...batch.candidates.slice(index + 1)];
        break;
      }
      batch.unread = batch.candidates.slice(index + 1);
      if (!readable) continue;
      if ((await this.readReviewTarget(target, key, match, lookup, batch)) === 'stop') break;
    }
    // A search alone does not show that threads can be read again.
    if (lookup.source.thread.until !== undefined && run.firstReadSent && !stoppedRead(run)) await this.pauseForHour('rate_limit');
    return this.settleThreadBatch(key, lookup, batch, settings);
  }

  private async prepareThreadBatch(book: ReviewBook, key: string, match: ReturnType<typeof reviewBook>, lookup: Lookup): Promise<ThreadBatch> {
    const { run, opened, topUp } = lookup;
    if (!lookup.progress) {
      lookup.progress = {
        version: 1,
        at: Date.now(),
        source: lookup.retrySource ?? book,
        threads: [],
        state: 'reading',
        opened,
        topUpAt: topUp?.at,
        ...(topUp?.threads.length && !topUp.retryTargets?.length && { keptGood: true as const }),
      };
    }
    const progress = lookup.progress;
    if (progress.opened !== undefined) progress.opened = opened;
    const pending = progress.pending;
    const savedTargets = progress.next?.map((id): ReviewTarget => ({ id, fallback: false, rank: 1 })) ?? lookup.savedTargets;
    const knownTargets = pending?.targets ?? savedTargets;
    const targets = knownTargets ?? (run.remaining > 0 ? await this.searchReviewThreads(key, lookup, match) : null);
    const retries = progress.retryTargets ?? [];
    if (targets) delete progress.retryTargets;
    progress.state = 'reading';
    const batch = {
      ...reviewThreadBatch(progress, targets && appendRetryTargets(targets, retries), topUp),
      failed: targets === null && !!run.firstReadSent && !stoppedRead(run),
    };
    if (!knownTargets && batch.unread.length) {
      this.setThreadCheckpoint(batch, lookup, batch.unread);
      await this.saveProgress(lookup.progressKey, progress);
    }
    return batch;
  }

  private async readReviewTarget(
    target: ReviewTarget,
    key: string,
    match: ReturnType<typeof reviewBook>,
    lookup: Lookup,
    batch: ThreadBatch,
  ): Promise<'continue' | 'stop'> {
    const { run, opened } = lookup;
    const { progress, threads } = batch;
    const remaining = run.remaining;
    const full = await this.readSource(key, 'thread', lookup, () => this.reddit.thread(run, target.id), target.id);
    const paid = run.remaining < remaining;
    const later = batch.attempts >= BACKGROUND_THREADS;
    const stopped = full === null && (stoppedRead(run) || run.bookBlocked);
    if (paid && !(stopped && !threads.length)) batch.attempts++;
    if (full === null) {
      if (paid && run.status === 403 && (await this.isPrivate(target.id))) return 'continue';
      if (paid && stopped && lookup.source?.thread.until !== undefined) {
        // The next probes of this book try its two following threads first, so one private thread cannot pass for an outage.
        batch.unread = batch.unread.toSpliced(2, 0, keepForRetry(target));
        return 'stop';
      }
      if (stopped || !paid) {
        batch.unread = [keepForRetry(target), ...batch.unread];
        return 'stop';
      }
      (progress.retryTargets ??= []).push(keepForRetry(target));
      batch.failed = true;
      return opened ? 'continue' : 'stop';
    }
    if (full === 'gone') return 'continue';
    const { announcement, thread } = matchReadThread(full, match, target, later && !target.retry);
    batch.afterAnnouncement = announcement ?? batch.afterAnnouncement;
    if (!thread) return 'continue';
    batch.keptIds.add(target.id);
    if (goodTarget(target)) progress.keptGood = true;
    threads.push(thread);
    progress.threads = reviewExcerpts(threads);
    this.setThreadCheckpoint(batch, lookup, batch.unread);
    await this.saveProgress(lookup.progressKey, progress);
    return !opened && !announcement && thread.comments.filter(({ body }) => isLongReviewComment(body)).length >= 15 ? 'stop' : 'continue';
  }

  private setThreadCheckpoint(batch: ThreadBatch, lookup: Lookup, targets?: ReviewTarget[]): void {
    const { progress, attempts, afterAnnouncement } = batch;
    const remaining = lookup.run.remaining;
    progress.attempts = attempts;
    progress.next = targets && unreadReviewTargets(targets);
    // A background turn can have zero left after an open spent more than three.
    progress.pending = { targets, remaining, spent: lookup.spent + lookup.readLimit - remaining, afterAnnouncement };
  }

  private async settleThreadBatch(key: string, lookup: Lookup, batch: ThreadBatch, settings: Limits): Promise<'ready' | Finished | 'stopped'> {
    const { run } = lookup;
    const { progress, unread } = batch;
    progress.attempts = batch.attempts;
    progress.next = batch.hasTargets ? unreadReviewTargets(unread) : undefined;
    delete progress.pending;
    const retries = unread.filter(({ retry }) => retry);
    if (retries.length) progress.retryTargets = [...(progress.retryTargets ?? []), ...retries];
    if (batch.failed || stoppedRead(run) || run.bookBlocked) progress.interrupted = true;
    const capped =
      run.bookBlocked ||
      (run.blockedMonth && !run.creditStopped) ||
      run.backgroundBlockedMonth ||
      run.dailyBlocked ||
      (run.remaining <= 0 && !stoppedRead(run));
    // A spent background share must not hold back an open, which can read more today.
    const emptyBackgroundAtOwnCap = run.backgroundReview && !progress.threads.length && !stoppedRead(run);
    if (capped && !emptyBackgroundAtOwnCap) lookup.cappedUntil = run.bookBlocked ? nextDay(Date.now()) : Date.now();
    if (run.backgroundBlockedMonth && this.activeOwnLookup) {
      this.rest('monthly_reserve', nextMonth(Date.parse(run.backgroundBlockedMonth)), settings);
    }
    if (stoppedRead(run)) {
      await this.stopAfterRead(run);
      if (!progress.threads.length) {
        this.setThreadCheckpoint(batch, lookup, batch.hasTargets ? unread : undefined);
        await this.keepPendingThreads(key, lookup, progress);
        const askedToWait = run.queuePaused && !run.rateLimited && !lookup.sourceFailed;
        return (capped || askedToWait) && batch.failed ? 'failed' : 'stopped';
      }
    }
    if (!progress.threads.length && batch.failed) return 'failed';
    if (progress.opened === false && (unread.length || progress.retryTargets?.length) && !stoppedRead(run)) {
      this.setThreadCheckpoint(batch, lookup, unread);
    }
    progress.state = 'ready';
    if (progress.threads.length) await this.saveProgress(lookup.progressKey, progress);
    return progress.threads.length ? 'ready' : 'nothing';
  }

  private async searchReviewThreads(key: string, lookup: Lookup, match: ReturnType<typeof reviewBook>) {
    // The book keeps its place, as in any pause.
    if (resting(lookup.source!.search, Date.now())) {
      lookup.run.queuePaused = true;
      return null;
    }
    const candidates = await this.readSource(key, 'search', lookup, () => this.reddit.searchThreads(lookup.run, match.searchText, 25));
    return candidates && rankedReviewTargets(candidates, match);
  }

  private async readSource<T>(key: string, kind: ReadKind, lookup: Lookup, read: () => Promise<T | null>, id = shortId(key)): Promise<T | null> {
    const { run } = lookup;
    const source = lookup.source!;
    const state = source[kind];
    const threadsDown = source.thread.until !== undefined;
    // A probe is one read, without the client's own second try.
    const kept = threadsDown || state.until !== undefined ? Math.max(0, run.remaining - 1) : 0;
    run.remaining -= kept;
    const before = run.remaining;
    let result: T | null;
    try {
      result = await read();
    } finally {
      run.remaining += kept;
    }
    const sent = run.remaining - kept < before;
    if (!sent || run.creditStopped) return result;
    if (result !== null) {
      this.onRead?.({ kind, id });
      if (kind === 'thread') this.threadAnsweredAt = Date.now();
      if (state.books.length || state.until !== undefined) await this.saveSource(lookup, kind, { books: [] });
      return result;
    }
    const wait = Math.min(DAY_MS, Math.max(HOUR_MS, run.retryAfterMs ?? 0));
    const books = [...state.books.filter((book) => book !== key), key].slice(-MAX_WAITING_BOOKS);
    if (run.status !== 401 && run.status !== 403) this.onRead?.({ kind, id, failure: run.failure ?? 'other' });
    const limited = run.rateLimited || wait > HOUR_MS;
    const down = limited || state.until !== undefined || books.length >= FAILED_BOOKS_TO_REST;
    await this.saveSource(lookup, kind, { books, ...(down && { until: Date.now() + wait }) });
    if (!limited && run.retryAfterMs) await this.pauseReads(Date.now() + run.retryAfterMs);
    // Searches are of no use while threads fail, but known targets can be read while searches fail.
    if (limited || threadsDown || (down && kind === 'thread')) run.rateLimited = true;
    else if (down) run.queuePaused = lookup.sourceFailed = true;
    return result;
  }

  /** A thread refused again and again while others answer is private. With a refused key no thread answers, so none counts. */
  private async isPrivate(id: string): Promise<boolean> {
    const before = await this.cache.get<Refusals>('feel', REFUSED, id);
    if (before && this.threadAnsweredAt <= before.at) return false;
    const times = (before?.times ?? 0) + 1;
    await this.cache.set('feel', REFUSED, id, { times, at: Date.now() } satisfies Refusals);
    return times >= REFUSALS_TO_SKIP;
  }

  private async pauseReads(until: number): Promise<void> {
    this.pausedUntil = Math.max(this.pausedUntil, until);
    await this.cache.set('feel', PAUSE, 'until', this.pausedUntil);
  }

  private async saveSource(lookup: Lookup, kind: ReadKind, state: ReadState): Promise<void> {
    lookup.source = { ...lookup.source!, [kind]: state };
    await this.cache.set('feel', PAUSE, SOURCE, lookup.source);
  }

  private async keepPendingThreads(key: string, lookup: Lookup, progress: ReviewProgress): Promise<void> {
    const previousKey = lookup.progressKey;
    lookup.progressKey = `${RESERVED_PREFIX}${key}`;
    await this.saveProgress(lookup.progressKey, progress);
    if (previousKey !== lookup.progressKey) await this.cache.set('feel', PROGRESS, previousKey, null).catch(() => undefined);
  }

  private async stopAfterRead(run: RedditReadRun): Promise<'stopped'> {
    if (run.rateLimited || run.unavailable) return this.pauseForHour(run.rateLimited ? 'rate_limit' : 'settings', run.retryAfterMs);
    if (run.creditStopped && this.activeOwnLookup) this.rest('credit', nextMonth(Date.now()));
    if (run.blockedMonth) await this.cache.set('feel', PAUSE, run.creditStopped ? 'credit' : 'month', run.blockedMonth);
    return 'stopped';
  }

  private async redditPaused(pauses: ReadonlyMap<string, PauseValue>, settings?: ReviewFetchSettings): Promise<boolean> {
    const now = Date.now();
    if (Math.max(this.pausedUntil, Number(pauses.get('until') ?? 0)) > now) return true;
    const month = redditReadMonth(new Date(now));
    if (pauses.get('credit') === month) return true;
    if (pauses.get('month') !== month) return false;
    const usage = await this.reddit.status(settings).catch(() => null);
    return !usage || !!usage.stopped || usage.reviewReads >= usage.reviewCap;
  }

  private async pauseForHour(reason: RestReason = 'ai_unavailable', wait = 0): Promise<'stopped'> {
    const until = Date.now() + Math.min(DAY_MS, Math.max(HOUR_MS, wait));
    const aiRest = reason === 'ai_unavailable' || reason === 'ai_budget' || reason === 'ai_calls';
    const aiConfig = aiRest ? await this.aiConfiguration() : undefined;
    if (this.activeOwnLookup) this.rest(reason, until, undefined, aiConfig);
    if (aiRest) {
      this.aiPause = { until, aiConfig };
      await this.cache.set('feel', PAUSE, 'ai', this.aiPause);
    } else {
      await this.pauseReads(until);
    }
    return 'stopped';
  }

  private async saveProgress(key: string, progress: ReviewProgress): Promise<void> {
    await this.cache.set('feel', PROGRESS, key, {
      ...progress,
      at: Date.now(),
      source: storableBook(progress.source),
      threads: progress.threads.map(({ post, comments }) => ({
        post: { ...post, title: storable(post.title), body: storable(post.body) },
        comments: comments.map((comment) => ({ ...comment, body: storable(comment.body) })),
      })),
    } satisfies ReviewProgress);
  }

  private async clearProgress(key: string): Promise<void> {
    await this.cache
      .setMany(
        'feel',
        PROGRESS,
        new Map([
          [key, null],
          [`${RESERVED_PREFIX}${key}`, null],
        ]),
      )
      .catch(() => undefined);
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
    const savedIds = new Set(lookup.topUp?.commentIds);
    const threads = reviewExcerpts(
      progress.threads.flatMap(({ post, comments }) => {
        if (!match.scanTitle(post.title).readable) return [];
        const eligible = comments.filter(({ id, body }) => !savedIds.has(id) && hasReviewWords(body));
        return eligible.length ? [{ post, comments: eligible }] : [];
      }),
    );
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
      comments = reviewWords(text, shown, match, (lookup.topUp?.comments ?? 0) > 0);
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
    if (!comments) {
      lookup.failure = 'ai';
      return 'failed';
    }
    await addThreadWords(this.cache, new Map([[writtenReviewKey(source), comments]]));
    lookup.commentIds = comments.map(({ id }) => id);
    await this.copyAnswer(book, { source, commentIds: lookup.commentIds });
    return comments.length ? 'done' : 'nothing';
  }

  private async updateUnfinished(key: string, book: ReviewBook, started: number): Promise<void> {
    try {
      const answer = await this.answer(key);
      if (answer) await this.trackUnfinished(key, book, answer);
    } catch (error) {
      this.lookupFailed(error, started, 'Could not update the unfinished Reddit books');
    }
  }

  private answer(key: string): Promise<SavedAnswer | undefined> {
    return this.cache.get<SavedAnswer>('feel', DOMAIN, key);
  }

  private async saveAnswer(key: string, saved: SavedAnswer | undefined, lookup: Lookup, outcome: Finished, book: ReviewBook): Promise<void> {
    const at = Date.now();
    const { progress, topUp } = lookup;
    const held = progress?.threads.map(({ post }) => post.id) ?? [];
    const failed = outcome === 'failed';
    const threads = failed ? [] : held;
    const targets = lookup.savedTargets ?? (!progress && !failed ? [] : undefined);
    const left = remainingTargets(progress, targets, failed ? held : [], [...(topUp?.threads ?? []), ...threads]);
    const interrupted =
      lookup.interrupted || progress?.interrupted || !lookup.run.backgroundReview || !held.length || progress?.state === 'reading' || undefined;
    const addition = {
      at,
      threads,
      source: storableBook(progress?.source ?? lookup.retrySource ?? book),
      commentIds: outcome === 'done' ? lookup.commentIds : [],
      attempts: progress?.attempts ?? (topUp?.attempts ?? topUp?.threads.length ?? 0) + threads.length,
      ...left,
      ...(interrupted && { interrupted: true as const }),
    };
    await this.cache.set(
      'feel',
      DOMAIN,
      key,
      finishReviewAnswer(saved, addition, {
        // Only the AI failed when threads are held.
        soon: !lookup.run.backgroundReview && !held.length,
        failed,
        topUp: topUp !== undefined,
        cappedUntil: lookup.cappedUntil,
        missed: !lookup.run.backgroundReview && !failed && progress?.interrupted,
      }),
    );
  }

  private async copyAnswer(book: ReviewBook, answer: Pick<SavedAnswer, 'source' | 'commentIds'>): Promise<void> {
    if (!answer.source || !answer.commentIds?.length || !editionsAgree(answer.source, book)) return;
    await copyThreadWords(this.cache, writtenReviewKey(answer.source), writtenReviewKey(book), answer.commentIds);
  }

  private async enqueue(key: string, book: ReviewBook): Promise<void> {
    const added = await withRedditWriteLease(this.cache, WAITING, async () => {
      const saved = await this.answer(key);
      if (saved && notDue(saved)) await this.copyAnswer(book, saved);
      const due = !!answerDue(saved, true);
      if (!due && !(saved?.topUp?.tries ?? saved?.tries)) return false;
      const queued = (await this.waiting.list()).find((waiting) => queuedKey(waiting) === key) as QueuedReviewBook | undefined;
      if (queued) {
        const titles = queued.reviewTitles ?? [queued.title];
        if (!titles.includes(book.title) && titles.length < MAX_TITLE_ALIASES) {
          const merged = { ...queued, reviewTitles: [...titles, book.title] };
          await this.waiting.add([merged]);
        }
        return due;
      }
      await this.waiting.add([queuedEntry(book)]);
      return due;
    });
    if (added) this.resume();
  }

  private async drain(timer: boolean): Promise<void> {
    this.wakeRequested = false;
    const started = Date.now();
    const waitingAtTick = timer ? await this.waiting.list() : undefined;
    if (started >= this.nextPruneAt) await this.pruneProgress(started);
    if (waitingAtTick?.length === 0) return;
    const settings = await this.settings.read().catch(() => null);
    const waiting = waitingAtTick ?? (await this.waiting.list());
    if (!waiting.length) return;
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, waiting.map(queuedKey));
    const notReady = [...answers].filter(([, answer]) => !answerDue(answer, true));
    const skip = new Set(notReady.map(([key]) => key));
    const finished = notReady.filter(([, answer]) => reviewFinished(answer)).map(([key]) => key);
    if (finished.length) await this.removeFinished(finished, 'not due');
    for (;;) {
      const pauses = await this.readPauses();
      if (await this.aiCooldown(Date.now(), pauses)) return;
      let candidates = (await this.waiting.list()).filter((item) => !skip.has(queuedKey(item)));
      if (!candidates.length) return;
      const now = Date.now();
      const noReads = !settings || settings.redditBooksPerDay === 0 || (await this.redditPaused(pauses, settings));
      const dayFull = !noReads && (await this.reads.get(`books:${utcDay(now)}`)).reads >= settings.redditBooksPerDay;
      let counted = new Set<string>();
      if (noReads || dayFull) {
        const keys = candidates.map(queuedKey);
        const held = await this.keysHoldingThreads(keys, answers);
        if (dayFull) counted = await this.reads.booksReadSince(keys, startOfDay(now));
        candidates = candidates.filter((item) => held.has(queuedKey(item)) || counted.has(queuedKey(item)));
      }
      const source = sourceState(pauses);
      const searchRests = resting(source.search, now);
      if (source.thread.until !== undefined || searchRests) {
        const targets = await this.keysWithTargets(candidates.map(queuedKey), true);
        const known = candidates.filter((item) => targets.has(queuedKey(item)));
        if (known.length || searchRests) candidates = known;
      }
      const suspects = failedInARow(source);
      const next = candidates.find((item) => !suspects.includes(queuedKey(item))) ?? candidates[0];
      if (!next) return;
      const key = queuedKey(next);
      const outcome = await this.lookup(queuedReference(next), true, noReads || (dayFull && !counted.has(key)));
      if (outcome === 'busy' && this.activeOwnLookup) {
        this.wakeRequested = true;
        return;
      }
      skip.add(key);
      if (outcome === 'busy' || outcome === 'stopped' || outcome === 'failed') continue;
      await this.removeFinished([key], outcome);
    }
  }

  private async pruneProgress(now: number): Promise<void> {
    this.nextPruneAt = now + HOUR_MS;
    await this.reads.pruneReviewProgress(new Date(now - PROGRESS_TTL_MS)).catch(() => this.queueFailed('prune', now));
  }

  private lookupFailed(error: unknown, started: number, message: string): void {
    const errorClass = error instanceof Error ? error.constructor.name : 'Unknown';
    // Store errors can include SQL parameters with full review text.
    this.logger.warn(
      `[discover.reddit_book_reviews] [fail] durationMs=${Date.now() - started} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - Reddit book review lookup failed`,
    );
  }

  private async hasNextBook(key?: string, labelOnly = false): Promise<boolean> {
    const keys = (await this.waiting.list()).map(queuedKey).filter((next) => next !== key);
    if (!keys.length) return false;
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, keys);
    let due = keys.filter((next) => answerDue(answers.get(next), true) !== undefined);
    if (resting(sourceState(await this.readPauses()).search, Date.now())) due = [...(await this.keysWithTargets(due, true))];
    return labelOnly ? (await this.keysHoldingThreads(due, answers)).size > 0 : due.length > 0;
  }

  private async keysHoldingThreads(keys: string[], answers: ReadonlyMap<string, SavedAnswer>, opened = true): Promise<Set<string>> {
    const checkpoints = await this.cache.getMany<ReviewProgress>(
      'feel',
      PROGRESS,
      keys.flatMap((key) => [key, `${RESERVED_PREFIX}${key}`]),
    );
    const now = Date.now();
    return new Set(keys.filter((key) => dueWork(checkpoints, key, answers.get(key), opened, now).checkpoint?.[1].threads.length));
  }

  /** Books that can go on without a search. */
  private async keysWithTargets(keys: string[], opened: boolean): Promise<Set<string>> {
    const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, keys);
    const checkpoints = await this.cache.getMany<ReviewProgress>(
      'feel',
      PROGRESS,
      keys.flatMap((key) => [key, `${RESERVED_PREFIX}${key}`]),
    );
    const now = Date.now();
    return new Set(
      keys.filter((key) => {
        const answer = answers.get(key);
        const { due, checkpoint } = dueWork(checkpoints, key, answer, opened, now);
        const progress = checkpoint?.[1];
        if (progress?.threads.length || progress?.pending?.targets || progress?.next) return true;
        return !!answer && (due === 'retry' || due === 'topUp') && !!savedReviewTargets(answer);
      }),
    );
  }

  private async removeFinished(keys: string[], outcome: Outcome): Promise<void> {
    await withRedditWriteLease(this.cache, WAITING, async () => {
      const answers = await this.cache.getMany<SavedAnswer>('feel', DOMAIN, keys);
      const removed = new Set<string>();
      for (const current of (await this.waiting.list()) as QueuedReviewBook[]) {
        const key = queuedKey(current);
        const answer = answers.get(key);
        if (!answer) continue;
        for (const title of current.reviewTitles ?? [current.title]) await this.copyAnswer({ ...queuedReference(current), title }, answer);
        const finished = reviewFinished(answer);
        if (!finished && (answer.capped || answer.topUp?.capped) && !answer.threads.length && !answer.comments) continue;
        const failed = (answer.topUp?.tries ?? answer.tries) > 0;
        if ((!finished && failed) || (outcome === 'not due' && answerDue(answer, true))) continue;
        removed.add(key);
      }
      await this.waiting.remove(removed);
    });
  }

  private queueFailed(operation: 'add' | 'resume' | 'prune', started: number): void {
    this.logger.warn(
      `[discover.reddit_book_review_queue] [fail] operation=${operation} durationMs=${Date.now() - started} errorClass=Error error="queue unavailable" - Reddit book review queue could not be updated`,
    );
  }
}

function sourceState(pauses: ReadonlyMap<string, PauseValue>): SourceState {
  return (pauses.get(SOURCE) as SourceState | undefined) ?? { search: { books: [] }, thread: { books: [] } };
}

/** The last background reads of a month, as many as opened books keep, are for ranked books. The lookup under way can use two of them. */
function atRankedReserve({ reviewReads, reviewCap }: RedditReadStatus): boolean {
  return reviewReads >= reviewCap - 2 * redditReadsKeptForOpens(reviewCap);
}

function shortId(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

function resting({ until }: ReadState, now: number): boolean {
  return until !== undefined && until > now;
}

/** While these books keep the source resting, another book tests it, so they cannot keep it resting. */
function failedInARow({ search, thread }: SourceState): string[] {
  const { books } = thread.until === undefined ? search : thread;
  const down = thread.until !== undefined || search.until !== undefined;
  return down && books.length >= FAILED_BOOKS_TO_REST ? books : [];
}

function startOfDay(now: number): Date {
  return new Date(nextDay(now) - DAY_MS);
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

function queuedEntry({ title, author, seriesName }: ReviewBook): QueuedReviewBook {
  return { title, authors: [author], seriesName, description: null, audibleId: null, genres: [] };
}

function queuedKey(book: QueuedFeelBook): string {
  return reviewKey(queuedReference(book));
}

function editionsAgree(source: ReviewBook, target: ReviewBook): boolean {
  return reviewKey(source) === reviewKey(target);
}

function stoppedRead(run: RedditReadRun): boolean {
  return !!(run.rateLimited || run.unavailable || run.blockedMonth || run.backgroundBlockedMonth || run.dailyBlocked || run.queuePaused);
}

function liveProgress(progress: ReviewProgress | undefined, now: number): progress is ReviewProgress {
  return progress?.version === 1 && progress.at + PROGRESS_TTL_MS > now;
}

function planLookup(lookup: Lookup, saved: SavedAnswer | undefined, due: ReturnType<typeof answerDue>): void {
  lookup.topUp = due === 'topUp' ? saved : undefined;
  if (!saved || (due !== 'topUp' && due !== 'retry')) return;
  lookup.savedTargets = savedReviewTargets(saved);
  lookup.retrySource = saved.source;
  lookup.interrupted = saved.interrupted;
}

/** Threads held for a top-up are labelled before a refresh, which would buy them again. */
function dueWork(
  checkpoints: ReadonlyMap<string, ReviewProgress>,
  key: string,
  answer: SavedAnswer | undefined,
  opened: boolean,
  now: number,
): { due: ReturnType<typeof answerDue>; checkpoint?: [string, ReviewProgress] } {
  const due = answerDue(answer, opened, now);
  if (answer && (due === 'refresh' || due === 'retry')) {
    const held = newestUsableProgress(checkpoints, key, answer, 'topUp', now);
    if (held?.[1].threads.length) return { due: 'topUp', checkpoint: held };
  }
  return { due, checkpoint: due && newestUsableProgress(checkpoints, key, answer, due, now) };
}

function newestUsableProgress(
  checkpoints: ReadonlyMap<string, ReviewProgress>,
  key: string,
  answer: SavedAnswer | undefined,
  due: ReturnType<typeof answerDue>,
  now: number,
): [string, ReviewProgress] | undefined {
  let newest: [string, ReviewProgress] | undefined;
  for (const id of [`${RESERVED_PREFIX}${key}`, key]) {
    const progress = checkpoints.get(id);
    if (!liveProgress(progress, now) || (newest && newest[1].at >= progress.at)) continue;
    if (due === 'topUp') {
      if (progress.topUpAt !== answer?.at) continue;
    } else if (progress.topUpAt !== undefined || (answer?.tries === 0 && !answer.capped && answer.at >= progress.at)) {
      continue;
    }
    if (progress.state === 'ready' || progress.threads.length || progress.pending) newest = [id, progress];
  }
  return newest;
}
