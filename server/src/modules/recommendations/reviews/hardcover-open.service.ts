import { Injectable, Logger } from '@nestjs/common';
import { DEFAULT_METADATA_CACHE_CONFIG } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { HardcoverFeelClient } from '../feel/hardcover-feel.client';
import { hardcoverFailure, type HardcoverFailure } from '../feel/hardcover-rest';
import { HARDCOVER_DUE, HARDCOVER_REVIEWS, type DueReviews, SAVED_REVIEWS_VERSION, type SavedReviews } from '../feel/reader-reviews';
import { RecordSourcesService } from '../feel/record-sources.service';
import type { OpinionBook } from '../opinions/opinion-sources';
import { workKey, type WorkRef } from '../pipeline/work-identity';

/** How long an open waits for a first lookup before it says the reviews are on their way. */
const OPEN_WAIT_MS = 3_000;
/** A failed book is asked about again after the first wait, then each time after the second, as for Reddit. */
const FIRST_RETRY_MS = 10 * 60_000;
const NEXT_RETRY_MS = 60 * 60_000;
/** Saved reviews, and an answer with none, are asked for again as often as the metadata fetch asks for its own answers. */
const FRESH_MS = DEFAULT_METADATA_CACHE_CONFIG.resultsTtlSeconds * 1000;
/** Books with nothing saved that are remembered here until Hardcover has answered for them. */
const MAX_FIRST_LOOKUPS = 5_000;
/** Books whose saved reviews are shown meanwhile. Past this the oldest makes room, and its next open asks again. */
const MAX_REFRESHES = 20;
/** The end of a longer rest is waited for in steps, as a new key ends it early. */
const LONGEST_TIMER_MS = 60_000;
const SHORTEST_RETRY_MS = 1_000;

interface Lookup {
  book: OpinionBook;
  key: string;
  askedAt: number;
  failed: boolean;
  /** It is left alone until then. */
  notBefore: number;
  /** Ends with the attempt now due, or when a rest puts that off. */
  attempt: Promise<void>;
  endAttempt: () => void;
}

/**
 * Fetches a book's Hardcover reviews when a reader opens it, so that the reviews page does not depend on the background
 * record job having reached the book. Never rejects: an open answer is either nothing to say or "queued". A book with
 * nothing saved stays queued through rests and failures until Hardcover has answered for it. It is saved as waiting too, so
 * that after a restart, or with no room here, the background fill fetches its reviews.
 */
@Injectable()
export class HardcoverOpenService {
  private readonly logger = new Logger(HardcoverOpenService.name);
  /** Books with nothing saved, by work key. They all go before the refreshes. */
  private readonly first = new Map<string, Lookup>();
  private readonly refreshes = new Map<string, Lookup>();
  private working = false;
  private running: Lookup | undefined;
  private restUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly hardcover: HardcoverFeelClient,
    private readonly recordSources: RecordSourcesService,
  ) {}

  async open(book: OpinionBook): Promise<'queued' | undefined> {
    try {
      if (!(await this.hardcover.apiKey())) return undefined;
      const key = workKey(reference(book));
      const now = Date.now();
      let saved: SavedReviews | undefined;
      try {
        saved = await this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key);
      } catch (error) {
        this.logReadFailure(key, now, error);
        return undefined;
      }
      if (saved && fresh(saved, Date.now())) return undefined;
      // A row with reviews is shown as saved while its replacement is fetched; one without is no answer yet.
      if (saved?.reviews.length) {
        this.refresh(book, key);
        void this.work();
        return undefined;
      }
      await this.saveWaiting(book, key);
      const lookup = this.remember(book, key);
      if (!lookup || lookup.notBefore > Date.now()) return 'queued';
      const { attempt } = lookup;
      void this.work();
      await this.waited(attempt);
      return this.first.has(key) ? 'queued' : undefined;
    } catch {
      return undefined;
    }
  }

  /** Due only once the lookup below has had its first tries. */
  private async saveWaiting(book: OpinionBook, key: string): Promise<void> {
    if (this.first.has(key)) return;
    const startedAt = Date.now();
    const due: DueReviews = { book: reference(book) };
    try {
      await this.cache.addDue('feel', HARDCOVER_DUE, key, due, new Date(startedAt + FIRST_RETRY_MS));
    } catch (error) {
      this.log(
        'warn',
        `[discover.hardcover_open] [fail] workKey=${key} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="write failed" - could not save an open book as waiting`,
      );
    }
  }

  /** The book's place among those with nothing saved; undefined when there is no room. */
  private remember(book: OpinionBook, key: string): Lookup | undefined {
    const waiting = this.first.get(key);
    if (waiting || this.first.size >= MAX_FIRST_LOOKUPS) return waiting;
    const lookup = newLookup(book, key);
    this.first.set(key, lookup);
    return lookup;
  }

  private refresh(book: OpinionBook, key: string): void {
    if (this.refreshes.has(key) || this.first.has(key)) return;
    if (this.refreshes.size >= MAX_REFRESHES) {
      const oldest = [...this.refreshes.values()].find((lookup) => lookup !== this.running);
      if (oldest) this.refreshes.delete(oldest.key);
    }
    this.refreshes.set(key, newLookup(book, key));
  }

  private async waited(attempt: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, OPEN_WAIT_MS);
    });
    try {
      await Promise.race([attempt, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Makes the lookups that are due, one at a time, and comes back for the others when the first of them is. Never rejects. */
  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      for (this.running = await this.next(); this.running; this.running = await this.next()) await this.lookup(this.running);
    } finally {
      this.working = false;
      this.comeBack();
    }
  }

  private async next(): Promise<Lookup | undefined> {
    if (!this.first.size && !this.refreshes.size) return undefined;
    this.restUntil = await this.hardcover.reviewsRestingUntil();
    if (this.restUntil > Date.now()) {
      for (const lookup of this.first.values()) putOff(lookup);
      return undefined;
    }
    return this.due(this.first) ?? this.due(this.refreshes);
  }

  private due(lookups: ReadonlyMap<string, Lookup>): Lookup | undefined {
    const now = Date.now();
    for (const lookup of lookups.values()) if (lookup.notBefore <= now) return lookup;
    return undefined;
  }

  private comeBack(): void {
    clearTimeout(this.timer);
    let dueAt = Infinity;
    for (const lookups of [this.first, this.refreshes]) for (const { notBefore } of lookups.values()) dueAt = Math.min(dueAt, notBefore);
    if (dueAt === Infinity) return;
    const wait = Math.max(dueAt, this.restUntil) - Date.now();
    this.timer = setTimeout(() => void this.work(), Math.min(Math.max(wait, 0), LONGEST_TIMER_MS));
    this.timer.unref();
  }

  /** Never rejects. A missing book keeps its saved reviews and refreshes their timestamp, or gets an empty row. */
  private async lookup(lookup: Lookup): Promise<void> {
    const { book, key } = lookup;
    const startedAt = Date.now();
    let apiKey: string | null = null;
    try {
      apiKey = await this.hardcover.apiKey();
      if (!apiKey || (await this.savedMeanwhile(lookup, startedAt))) return this.finish(lookup);
      this.log('debug', `[discover.hardcover_open] [start] workKey=${key} - reading Hardcover reviews for an open book`);
      const work = reference(book);
      const answer = await this.hardcover.reviewsForOpen(work, apiKey);
      if (answer === undefined) {
        this.logEnd(key, startedAt, 'resting', 0);
        return this.retryLater(lookup, { kind: 'resting' });
      }
      let reviews = answer;
      if (reviews === null) {
        const readStartedAt = Date.now();
        let saved: SavedReviews | undefined;
        try {
          saved = await this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key);
        } catch (error) {
          this.logReadFailure(key, readStartedAt, error);
          return this.retryLater(lookup, null);
        }
        reviews = saved?.reviews ?? [];
      }
      if (!(await this.recordSources.saveHardcover(work, reviews))) return this.retryLater(lookup, null);
      this.finish(lookup);
      this.logEnd(key, startedAt, answer === null ? 'missing' : 'found', reviews.length);
    } catch (error) {
      const failure = hardcoverFailure(error);
      const { errorClass, detail } = logError(error, apiKey);
      this.retryLater(lookup, failure);
      this.log(
        'warn',
        `[discover.hardcover_open] [fail] workKey=${key} durationMs=${Date.now() - startedAt} reason=${failure?.kind ?? 'book'} errorClass=${errorClass} error="${detail}" - could not read Hardcover reviews for an open book`,
      );
    }
  }

  /** Whether the background fill or another process saved reviews for a book that had to wait. */
  private async savedMeanwhile({ key, askedAt }: Lookup, now: number): Promise<boolean> {
    if (askedAt === now) return false;
    const saved = await this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key);
    return !!saved && fresh(saved, now);
  }

  private finish(lookup: Lookup): void {
    this.lookupsOf(lookup).delete(lookup.key);
    lookup.endAttempt();
  }

  /** Puts the book behind the others: after a refusal or throttle until Hardcover's rest ends, after another failure for a wait of its own. */
  private retryLater(lookup: Lookup, failure: HardcoverFailure | null): void {
    const now = Date.now();
    if (failure && failure.kind !== 'down') lookup.notBefore = now + SHORTEST_RETRY_MS;
    else {
      lookup.notBefore = now + (lookup.failed ? NEXT_RETRY_MS : FIRST_RETRY_MS);
      lookup.failed = true;
    }
    const lookups = this.lookupsOf(lookup);
    lookups.delete(lookup.key);
    lookups.set(lookup.key, lookup);
    putOff(lookup);
  }

  private lookupsOf(lookup: Lookup): Map<string, Lookup> {
    return this.first.get(lookup.key) === lookup ? this.first : this.refreshes;
  }

  private logEnd(key: string, startedAt: number, outcome: 'found' | 'missing' | 'resting', count: number): void {
    this.log(
      'debug',
      `[discover.hardcover_open] [end] workKey=${key} durationMs=${Date.now() - startedAt} outcome=${outcome} reviews=${count} - read Hardcover reviews for an open book`,
    );
  }

  private logReadFailure(key: string, startedAt: number, error: unknown): void {
    this.log(
      'warn',
      `[discover.hardcover_open] [fail] workKey=${key} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="read failed" - could not read saved Hardcover reviews`,
    );
  }

  private log(level: 'debug' | 'warn', message: string): void {
    try {
      this.logger[level](message);
    } catch {
      // A logging failure must not affect review lookups or their backoff.
    }
  }
}

function newLookup(book: OpinionBook, key: string): Lookup {
  return startAttempt({ book, key, askedAt: Date.now(), failed: false, notBefore: 0 });
}

/** Lets the opens that wait for this attempt answer; later opens wait for the next one. */
function putOff(lookup: Lookup): void {
  lookup.endAttempt();
  startAttempt(lookup);
}

function startAttempt(lookup: Omit<Lookup, 'attempt' | 'endAttempt'>): Lookup {
  let endAttempt!: () => void;
  const attempt = new Promise<void>((resolve) => (endAttempt = resolve));
  return Object.assign(lookup, { attempt, endAttempt });
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function logError(error: unknown, apiKey: string | null): { errorClass: string; detail: string } {
  const redact = (value: string) => sanitizeLogValue(apiKey ? value.replaceAll(apiKey.trim(), '[REDACTED]') : value);
  return {
    errorClass: error instanceof Error ? redact(error.name) : 'UnknownError',
    detail: redact(error instanceof Error ? error.message : String(error)),
  };
}

function reference({ title, author }: OpinionBook): WorkRef {
  return { title, authors: [author] };
}

/** A row of this version that is young enough: no request is made for it. */
function fresh(saved: SavedReviews, now: number): boolean {
  return saved.version === SAVED_REVIEWS_VERSION && now - saved.savedAt < FRESH_MS;
}
