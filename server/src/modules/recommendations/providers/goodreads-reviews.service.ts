import { MetadataProviderKey } from '@bookorbit/types';
import { ConflictException, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { ProviderThrottleTracker } from '../../metadata-fetch/provider-throttle.tracker';
import { sleep } from '../../metadata-fetch/providers/provider-utils';
import { DAY_MS } from '../discover.constants';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import type { QueuedFeelBook } from '../feel/feel.service';
import { WaitingBooks } from '../feel/waiting-books';
import { GOODREADS_ORIGIN, LIST_TIMEOUT_MS } from '../lists/list.config';
import type { OpinionBook } from '../opinions/opinion-sources';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import type { ReviewWantedRepository, WantedBook } from '../reviews/review-wanted.repository';
import { bookPagesPresent, parseGoodreadsBookPage, saveBookPage, savedBookPages } from './goodreads-book-page';
import {
  GoodreadsReviewRequestError,
  type GoodreadsReviewRequests,
  type GoodreadsSimilarClient,
  type GoodreadsStopReason,
} from './goodreads-similar.client';

const PROVIDER = MetadataProviderKey.GOODREADS;
const PACE_MS = 25_000;
const HOUR_MS = 60 * 60_000;
const LEASE_MS = 25 * 60_000;
const BOOK_ID = /^\d{1,12}$/;
const FILL = ['feel', 'lease', 'goodreads-fill'] as const;
const OPEN_LEASE = ['feel', 'lease', 'goodreads-opened'] as const;
const STATE = ['feel', 'goodreads-fill', 'state'] as const;
const OPENED = 'goodreads-opened';
const RESOLVED = 'goodreads-open';
const FAILED = 'goodreads-page-failed';

type OnSaved = (book: QueuedFeelBook) => Promise<void>;
type Store = Pick<DiscoverStoreRepository, 'get' | 'getMany' | 'getManyEmptied' | 'set' | 'setMany' | 'claimLease' | 'releaseLease'>;

interface Options {
  enabled: () => Promise<boolean>;
  on: () => Promise<boolean>;
  background: () => Promise<boolean>;
  wanted: Pick<ReviewWantedRepository, 'goodreadsNext'>;
  metadataBusy: () => Promise<boolean>;
  lastMetadataPage: ReviewWantedRepository['lastMetadataPage'];
  listId: (work: WorkRef) => Promise<string | null>;
}

interface Stop {
  at: number;
  status: number | null;
  reason: GoodreadsStopReason;
}

interface FillState {
  lastStart: number;
  paceMs: number;
  lastStop: Stop | null;
  stopUntil: number;
  off: boolean;
  failures: number;
  restUntil: number;
}

const INITIAL_STATE: FillState = { lastStart: 0, paceMs: PACE_MS, lastStop: null, stopUntil: 0, off: false, failures: 0, restUntil: 0 };

class PageClock {
  private observed?: { at: number; wall: number; monotonic: number };

  delay(at: number, pace: number): number {
    if (!at) return 0;
    const now = Date.now();
    const monotonicNow = performance.now();
    if (this.observed?.at !== at || this.observed.wall > now) {
      const wall = Math.min(at, now);
      this.observed = { at, wall, monotonic: monotonicNow - (now - wall) };
    }
    return Math.max(0, pace - (now - this.observed.wall), pace - (monotonicNow - this.observed.monotonic));
  }
}

export type GoodreadsOpen = { at: number } & ({ goodreadsId: string; from: 'list' } | { goodreadsId: null; reason: 'no_id' });

type Target = { book: QueuedFeelBook; goodreadsId: string } & (
  { key: string; bookId?: never; group?: never } | { bookId: number; group: WantedBook['group']; key?: never }
);

type Outcome = 'saved' | 'gone' | 'failed' | 'disallowed' | 'robots' | 'stopped' | 'blocked' | 'busy' | 'paced' | 'empty';
interface FetchResult {
  bookId?: number;
  key?: string;
  goodreadsId?: string;
  outcome: Outcome;
  statuses: number[];
}

export class GoodreadsReviewsService {
  private readonly logger = new Logger(GoodreadsReviewsService.name);
  private readonly waiting: WaitingBooks;
  private readonly robots;
  private readonly opening = new Set<string>();
  private readonly pageClock = new PageClock();
  private readonly metadataClock = new PageClock();
  private lastSentAt = -Infinity;
  private pendingState?: FillState;
  private retainedLease?: Date;
  private batch: WantedBook[] = [];
  private emptyUntil = 0;
  private requests?: GoodreadsReviewRequests;
  private running = false;
  private backgroundWait = new AbortController();
  private backgroundWakeRequested = false;
  private onSaved?: OnSaved;
  private destroyed = false;

  constructor(
    private readonly cache: Store,
    private readonly client: Pick<GoodreadsSimilarClient, 'reviewPage' | 'reviewRobots'>,
    private readonly throttle: Pick<ProviderThrottleTracker, 'isThrottled' | 'record'>,
    private readonly options: Options,
  ) {
    this.waiting = new WaitingBooks(cache, OPENED, workKey);
    this.robots = client.reviewRobots(() => this.requests!);
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    this.backgroundWait.abort();
  }

  saved(bookIds: string[]) {
    return savedBookPages(this.cache, bookIds);
  }

  async stopStatus(): Promise<{ lastStop: { at: string; status: number | null; reason: GoodreadsStopReason } | null; off: boolean }> {
    const { lastStop, off } = await this.state();
    return { lastStop: lastStop && { ...lastStop, at: new Date(lastStop.at).toISOString() }, off };
  }

  async restart(): Promise<void> {
    if (!(await this.state()).off) return;
    const held = await this.claimFillLease();
    if (!held) throw new ConflictException('A Goodreads review request is running');
    try {
      const state = await this.state();
      if (!state.off) return;
      await this.cache.set(...STATE, { ...state, lastStop: null, off: false });
      this.pendingState = undefined;
    } finally {
      await this.releaseFillLease(held);
    }
  }

  open(book: OpinionBook, ownIds: string[]): void {
    const work = { title: book.title, authors: [book.author] };
    const key = workKey(work);
    if (this.opening.has(key)) return;
    this.opening.add(key);
    const startedAt = Date.now();
    void this.enqueue(work, key, ownIds)
      .catch((error: unknown) => {
        this.logFailure(startedAt, error);
      })
      .finally(() => this.opening.delete(key));
  }

  /** Saved data only. "later" is a page not read yet that nothing will be asked for now; undefined is a page that was read. */
  async openStatus(book: OpinionBook, ownIds: string[]): Promise<'queued' | 'unavailable' | 'later' | undefined> {
    const key = workKey({ title: book.title, authors: [book.author] });
    const opening = this.opening.has(key);
    const [state, enabled, waiting, resolved] = await Promise.all([
      this.state(),
      this.options.enabled(),
      this.waiting.list(),
      this.cache.get<GoodreadsOpen>('feel', RESOLVED, key),
    ]);
    const ids = [...ownIds, resolved?.goodreadsId].filter((id) => typeof id === 'string' && BOOK_ID.test(id)) as string[];
    if (ids.length && (await bookPagesPresent(this.cache, ids)).size) return;
    // Only a missing page, another book's or one robots.txt forbids is put off for longer than a day.
    const failed = await this.cache.getMany<{ failedAt: number; until: number }>('feel', FAILED, ids);
    const isGone = (id: string) => {
      const row = failed.get(id);
      return !!row && row.until > Date.now() && row.until - row.failedAt > DAY_MS;
    };
    if (ids.length && ids.every(isGone)) return 'unavailable';
    const paused = !enabled || state.off || Math.max(state.stopUntil, state.restUntil) > Date.now() || this.throttle.isThrottled(PROVIDER);
    if (!ids.length && resolved && resolved.at + 30 * DAY_MS > Date.now()) return paused ? undefined : 'unavailable';
    if (paused) return 'later';
    return opening || waiting.some((book) => workKey(book) === key && ids.includes(book.goodreadsId ?? '')) ? 'queued' : 'later';
  }

  resume(onSaved?: OnSaved): void {
    if (onSaved) this.onSaved = onSaved;
    if (this.running || this.destroyed) return;
    this.running = true;
    const startedAt = Date.now();
    void this.run()
      .catch((error: unknown) => this.logFailure(startedAt, error))
      .finally(() => {
        this.running = false;
        if (this.backgroundWakeRequested) {
          this.backgroundWakeRequested = false;
          this.resume();
        }
      });
  }

  backgroundChanged(on: boolean): void {
    if (!on) {
      this.backgroundWakeRequested = false;
      this.backgroundWait.abort();
      this.backgroundWait = new AbortController();
      return;
    }
    this.emptyUntil = 0;
    if (this.running) this.backgroundWakeRequested = true;
    else this.resume();
  }

  private async run(): Promise<void> {
    while (!this.destroyed) {
      const background = await this.backgroundSignal();
      const result = await this.fetchOne(background);
      if (!['saved', 'gone', 'failed', 'disallowed', 'paced'].includes(result.outcome)) return;
      const waitSignal = result.key === undefined ? background : undefined;
      if (this.destroyed || (waitSignal && !(await this.backgroundOn(waitSignal)))) return;
      try {
        await sleep(PACE_MS, waitSignal);
      } catch (error) {
        if (!waitSignal?.aborted) throw error;
        return;
      }
    }
  }

  async fetchNext(): Promise<FetchResult> {
    return this.fetchOne(await this.backgroundSignal());
  }

  private async fetchOne(background?: AbortSignal): Promise<FetchResult> {
    const startedAt = Date.now();
    // Reader requests keep their own persisted queue so an opened book can still be retried after a pause or restart.
    if (background?.aborted || (!background && !(await this.waiting.list()).length)) return { outcome: 'blocked', statuses: [] };
    const state = await this.state();
    if (!this.pendingState) {
      if (!(await this.available(state))) return { outcome: 'blocked', statuses: [] };
      if (this.pageDelay(state) > 0) return { outcome: 'paced', statuses: [] };
    }
    const held = await this.claimFillLease();
    if (!held) return { outcome: 'busy', statuses: [] };
    try {
      const latest = await this.state();
      if (this.pendingState && !(await this.saveState(latest, startedAt))) return { outcome: 'blocked', statuses: [] };
      if (!(await this.available(latest))) return { outcome: 'blocked', statuses: [] };
      if (this.pageDelay(latest) > 0) return { outcome: 'paced', statuses: [] };
      const target = await this.nextTarget(background);
      if (!target) return { outcome: 'empty', statuses: [] };
      return await this.fetchClaimed(target, latest, held, background, startedAt);
    } finally {
      this.requests = undefined;
      await this.releaseFillLease(held);
    }
  }

  private async claimFillLease(): Promise<Date | undefined> {
    const now = new Date();
    const retained = this.retainedLease;
    this.retainedLease = undefined;
    if (retained && retained > now) return retained;
    const held = new Date(now.getTime() + LEASE_MS);
    if (await this.cache.claimLease(...FILL, now, held)) return held;
  }

  private async releaseFillLease(held: Date): Promise<void> {
    const now = new Date();
    if (this.pendingState && held > now) {
      this.retainedLease = held;
      return;
    }
    await this.cache.releaseLease(...FILL, held, now);
  }

  private async fetchClaimed(
    first: Target,
    state: FillState,
    held: Date,
    background: AbortSignal | undefined,
    startedAt: number,
  ): Promise<FetchResult> {
    const statuses: number[] = [];
    let sent = false;
    let target = first;
    const requests: GoodreadsReviewRequests = {
      statuses,
      beforeRequest: async (newPage) => {
        const fill = target.bookId === undefined ? undefined : background;
        if (fill && !(await this.backgroundOn(fill))) return false;
        if (newPage && !(await this.waitForPage(state, fill))) return false;
        if (!(await this.available(state)) || Date.now() + LIST_TIMEOUT_MS >= held.getTime()) return false;
        state.lastStart = Math.max(state.lastStart, Date.now());
        return (await this.saveState(state, startedAt)) && (!fill || (await this.backgroundOn(fill)));
      },
      sent: () => {
        sent = true;
        state.lastStart = Math.max(state.lastStart, Date.now());
        this.lastSentAt = performance.now();
      },
    };
    this.requests = requests;
    let outcome: Outcome;
    let notify = false;
    try {
      await this.robots.allows(GOODREADS_ORIGIN);
      state.paceMs = Math.max(PACE_MS, this.robots.crawlDelayMs);
      if (sent) {
        const fill = target.bookId === undefined ? undefined : background;
        if (!(await this.waitForPage(state, fill))) {
          await this.saveState(state, startedAt);
          return { outcome: 'blocked', statuses };
        }
        const next = await this.nextTarget(background);
        if (!next) {
          await this.saveState(state, startedAt);
          return { outcome: 'empty', statuses };
        }
        target = next;
      }
      this.logger.debug(`[discover.goodreads_reviews] [start] goodreadsId=${target.goodreadsId} - Goodreads review request started`);
      const html = await this.client.reviewPage(target.goodreadsId, this.robots, requests);
      try {
        const page = parseGoodreadsBookPage(html, target.goodreadsId);
        if (page.problem) outcome = page.problem === 'other book' ? 'gone' : 'failed';
        else {
          await saveBookPage(this.cache, target.goodreadsId, page);
          outcome = 'saved';
          notify = !!page.reviews.length && target.group !== undefined && target.group < 6;
        }
      } catch (error) {
        this.logFailure(startedAt, error);
        outcome = 'failed';
      }
    } catch (error) {
      if (!(error instanceof GoodreadsReviewRequestError)) {
        if (sent) await this.saveState(state, startedAt);
        throw error;
      }
      outcome = error.outcome;
      if (outcome === 'stopped') this.stop(state, error);
      if (error.status === 503 && error.retryAfterSeconds !== undefined) {
        this.rest(state, error.retryAfterSeconds * 1000);
      }
    }
    if (sent || outcome === 'disallowed') await this.storeOutcome(state, target, outcome, startedAt);
    if (notify) await this.notify(target.book);
    this.logResult(target.goodreadsId, startedAt, outcome, statuses);
    return {
      ...(target.bookId === undefined ? { key: target.key } : { bookId: target.bookId }),
      goodreadsId: target.goodreadsId,
      outcome,
      statuses,
    };
  }

  private async enqueue(work: WorkRef, key: string, ownIds: string[]): Promise<void> {
    const state = await this.state();
    if (!(await this.options.enabled()) || state.off || state.stopUntil > Date.now() || this.throttle.isThrottled(PROVIDER)) return;
    let goodreadsId = ownIds.find((id) => BOOK_ID.test(id));
    if (!goodreadsId) {
      const resolved = await this.cache.get<GoodreadsOpen>('feel', RESOLVED, key);
      if (resolved?.goodreadsId) goodreadsId = resolved.goodreadsId;
      else if (resolved && resolved.at + 30 * DAY_MS > Date.now()) return;
      else {
        goodreadsId = (await this.options.listId(work)) ?? undefined;
        await this.cache.set(
          'feel',
          RESOLVED,
          key,
          goodreadsId ? { at: Date.now(), goodreadsId, from: 'list' } : { at: Date.now(), goodreadsId: null, reason: 'no_id' },
        );
      }
    }
    if (!goodreadsId || (await this.alreadyHandled(goodreadsId))) return;
    await this.changeWaiting(() => this.waiting.add([{ ...work, goodreadsId, audibleId: null, description: null, genres: [] }]));
    this.resume();
  }

  private async nextTarget(background?: AbortSignal): Promise<Target | undefined> {
    const opened = await this.waiting.list();
    const ids = [...new Set(opened.flatMap(({ goodreadsId }) => (goodreadsId && BOOK_ID.test(goodreadsId) ? [goodreadsId] : [])))];
    if (ids.length) {
      const [saved, failed] = await Promise.all([bookPagesPresent(this.cache, ids), this.cache.getMany<{ until: number }>('feel', FAILED, ids)]);
      const done = new Set(opened.filter(({ goodreadsId }) => goodreadsId && saved.has(goodreadsId)).map(workKey));
      if (done.size) await this.changeWaiting(() => this.waiting.remove(done));
      const book = opened.find(
        ({ goodreadsId }) =>
          goodreadsId && BOOK_ID.test(goodreadsId) && !saved.has(goodreadsId) && (failed.get(goodreadsId)?.until ?? 0) <= Date.now(),
      );
      if (book?.goodreadsId) return { book, goodreadsId: book.goodreadsId, key: workKey(book) };
    }
    if (!background || this.emptyUntil > Date.now() || !(await this.backgroundOn(background)) || !(await this.options.background())) return;
    const pending = await this.nextInBatch(background);
    if (pending) return pending;
    if (!(await this.backgroundOn(background))) return;
    this.batch = await this.options.wanted.goodreadsNext(10, new Date());
    const next = await this.nextInBatch(background);
    if (!next) this.emptyUntil = Date.now() + HOUR_MS;
    return next;
  }

  private async nextInBatch(background: AbortSignal): Promise<Target | undefined> {
    while (this.batch.length && !background.aborted) {
      const { bookId, group, goodreadsId, ...details } = this.batch[0];
      if (goodreadsId && BOOK_ID.test(goodreadsId) && !(await this.alreadyHandled(goodreadsId))) {
        return { bookId, group, goodreadsId, book: { ...details, own: true, goodreadsId } };
      }
      this.batch.shift();
    }
  }

  private async alreadyHandled(id: string): Promise<boolean> {
    const [saved, failure] = await Promise.all([bookPagesPresent(this.cache, [id]), this.cache.get<{ until: number }>('feel', FAILED, id)]);
    return saved.has(id) || (failure?.until ?? 0) > Date.now();
  }

  private async changeWaiting(change: () => Promise<void>): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const held = new Date(Date.now() + PACE_MS);
      if (await this.cache.claimLease(...OPEN_LEASE, new Date(), held)) {
        try {
          await change();
        } finally {
          await this.cache.releaseLease(...OPEN_LEASE, held, new Date());
        }
        return;
      }
      await sleep(25);
    }
    throw new ConflictException('The Goodreads opened book queue is busy');
  }

  private async storeOutcome(state: FillState, target: Target, outcome: Outcome, startedAt: number): Promise<void> {
    const now = Date.now();
    if (outcome === 'failed' || outcome === 'gone' || outcome === 'disallowed') {
      const days = outcome === 'failed' ? 1 : 30;
      try {
        await this.cache.set('feel', FAILED, target.goodreadsId, { failedAt: now, until: now + days * DAY_MS });
      } catch (error) {
        this.logFailure(startedAt, error);
        this.rest(state);
      }
    }
    if (outcome === 'failed') {
      state.failures += 1;
      if (state.failures >= 3) {
        this.rest(state);
        state.failures = 0;
      }
    } else if (outcome === 'saved' || outcome === 'gone') state.failures = 0;
    if (outcome === 'robots') this.rest(state);
    await this.saveState(state, startedAt);
    if (outcome === 'failed' || outcome === 'gone' || outcome === 'saved' || outcome === 'disallowed') {
      if (target.bookId !== undefined) this.batch.shift();
      if (target.key && outcome !== 'failed') await this.changeWaiting(() => this.waiting.remove(new Set([target.key])));
    }
  }

  private stop(state: FillState, error: GoodreadsReviewRequestError): void {
    const at = Date.now();
    this.throttle.record(PROVIDER, error.retryAfterSeconds);
    state.failures = 0;
    state.off = !!state.lastStop && state.lastStop.at + DAY_MS > at;
    state.lastStop = { at, status: error.status, reason: error.reason ?? 'refused' };
    state.stopUntil = Math.max(state.stopUntil, at + Math.max(HOUR_MS, (error.retryAfterSeconds ?? 0) * 1000));
  }

  private rest(state: FillState, delay = HOUR_MS): void {
    state.restUntil = Math.max(state.restUntil, Date.now() + Math.max(HOUR_MS, delay));
  }

  private async state(): Promise<FillState> {
    const saved = { ...INITIAL_STATE, ...(await this.cache.get<FillState>(...STATE)) };
    const pending = this.pendingState;
    if (!pending) return saved;
    return {
      lastStart: Math.max(saved.lastStart, pending.lastStart),
      paceMs: Math.max(saved.paceMs, pending.paceMs),
      lastStop: (pending.lastStop?.at ?? -Infinity) >= (saved.lastStop?.at ?? -Infinity) ? pending.lastStop : saved.lastStop,
      stopUntil: Math.max(saved.stopUntil, pending.stopUntil),
      off: saved.off || pending.off,
      failures: pending.failures,
      restUntil: Math.max(saved.restUntil, pending.restUntil),
    };
  }

  private async saveState(state: FillState, startedAt: number): Promise<boolean> {
    this.pendingState = { ...state };
    try {
      await this.cache.set(...STATE, this.pendingState);
      this.pendingState = undefined;
      return true;
    } catch (error) {
      this.logFailure(startedAt, error);
      return false;
    }
  }

  private pageDelay(state: FillState): number {
    return Math.max(this.pageClock.delay(state.lastStart, state.paceMs), state.paceMs - (performance.now() - this.lastSentAt));
  }

  private async waitForPage(state: FillState, signal?: AbortSignal): Promise<boolean> {
    try {
      for (let delay = this.pageDelay(state); delay > 0; delay = this.pageDelay(state)) await sleep(Math.ceil(delay), signal);
      return !signal?.aborted;
    } catch (error) {
      if (!signal?.aborted) throw error;
      return false;
    }
  }

  private async backgroundSignal(): Promise<AbortSignal | undefined> {
    const { signal } = this.backgroundWait;
    if (await this.backgroundOn(signal)) return signal;
  }

  private async backgroundOn(signal: AbortSignal): Promise<boolean> {
    return !signal.aborted && (await this.options.on()) && !signal.aborted;
  }

  private async available(state: FillState): Promise<boolean> {
    if (this.destroyed || state.off || Date.now() < Math.max(state.stopUntil, state.restUntil) || this.throttle.isThrottled(PROVIDER)) return false;
    if (!(await this.options.enabled()) || (await this.options.metadataBusy())) return false;
    const { at, monotonicAt } = await this.options.lastMetadataPage();
    return (
      this.metadataClock.delay(at, state.paceMs) === 0 &&
      performance.now() - (monotonicAt ?? -Infinity) >= state.paceMs &&
      !this.throttle.isThrottled(PROVIDER)
    );
  }

  private async notify(book: QueuedFeelBook): Promise<void> {
    const startedAt = Date.now();
    try {
      await this.onSaved?.(book);
    } catch (error) {
      this.logFailure(startedAt, error);
    }
  }

  private logResult(id: string, startedAt: number, outcome: Outcome, statuses: number[]): void {
    const fields = `goodreadsId=${id} durationMs=${Date.now() - startedAt} outcome=${outcome} statuses=${statuses.join(',') || 'none'}`;
    if (outcome === 'failed' || outcome === 'stopped' || outcome === 'robots') {
      this.logger.warn(
        `[discover.goodreads_reviews] [fail] ${fields} errorClass=GoodreadsReviewRequestError error="${sanitizeLogValue(outcome)}" - Goodreads review request ended early`,
      );
    } else {
      this.logger.debug(`[discover.goodreads_reviews] [end] ${fields} - Goodreads review request ended`);
    }
  }

  private logFailure(startedAt: number, error: unknown): void {
    const errorClass = sanitizeLogValue(error instanceof Error ? error.name : 'UnknownError');
    this.logger.warn(
      `[discover.goodreads_reviews] [fail] durationMs=${Date.now() - startedAt} errorClass="${errorClass}" error="review fill operation failed" - Goodreads review fill operation failed`,
    );
  }
}
