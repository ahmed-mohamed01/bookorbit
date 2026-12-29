import { Injectable, InternalServerErrorException, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { DiscoverMyReviewsSettings } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DISCOVER_LIKE_BUILD_DELAY_MS, DISCOVER_RETRY_MS, PASS_GAP_MS } from '../discover.constants';
import { FeelService, type QueuedFeelBook } from '../feel/feel.service';
import type { BookRecord } from '../pipeline/book-record';
import { libraryBlurb } from '../pipeline/own-feel-books';
import { workKey } from '../pipeline/work-identity';
import { matchNames, matchTexts } from '../tastes/match-text';
import { TasteSettingsService, type MatchModel } from '../tastes/taste-settings.service';
import { packVectors, unpackVectors } from '../tastes/vector-math';
import { MyReviewAiService } from './my-review-ai.service';
import { hashReviewInput, readReview, reviewPrompt, reviewRecord, reviewText, type ReviewExtraction } from './my-review-prompt';
import { MyReviewsRepository, type ReviewPosition } from './my-reviews.repository';

const PAGE = 100;
const REVIEW_LEASE = 'my-reviews';
const PASS_LEASE_MS = 20 * 60_000;
const REQUEST_WINDOW_MS = PASS_GAP_MS + 60_000;
const RECORD_QUEUE_DOMAIN = 'my-review-record-queue';
const REQUESTS_PER_PASS = 4;
// Give the provider an hour to recover before resending a private review.
const OUTAGE_RETRY_MS = 60 * 60 * 1000;
const START = { userId: 0, bookId: 0 };
type ReviewRow = Awaited<ReturnType<MyReviewsRepository['scan']>>[number];

interface ReviewPass {
  until: Date;
  requests: number;
  queueMarksReadable: boolean;
}

export interface MyReviewEvidence extends ReviewExtraction {
  bookId: number;
  workKey: string;
  vectorModel: MatchModel | null;
  /** Same order as named. Null while vectors are pending. */
  namedVectors: Float32Array[] | null;
}

export interface ReviewReader {
  readForUser(userId: number): AsyncIterable<MyReviewEvidence> | Iterable<MyReviewEvidence>;
}

@Injectable()
export class MyReviewsService implements ReviewReader, OnModuleDestroy {
  private readonly logger = new Logger(MyReviewsService.name);
  private after: ReviewPosition = START;
  private rotatedAt = -Infinity;
  private lastSender: 'unread' | 'rotation' | undefined;
  private running = false;
  private stopping = false;
  private held: ReviewPass | null = null;
  private readonly retryAt = new Map<string, number>();
  /** What got an unusable reply once, so that a second one is the last. */
  private readonly failedOnce = new Map<string, string>();
  private embedRestUntil = 0;

  constructor(
    private readonly repository: MyReviewsRepository,
    private readonly ai: MyReviewAiService,
    private readonly feel: FeelService,
    private readonly tastes: TasteSettingsService,
    private readonly cache: DiscoverStoreRepository,
  ) {}

  async settings(userId: number): Promise<DiscoverMyReviewsSettings> {
    const [{ enabled, shown }, available] = await Promise.all([this.repository.preference(userId), this.available()]);
    return { enabled, available, shown };
  }

  /** Wakes nothing: the first reading follows at the next tick. */
  async markShown(userId: number): Promise<DiscoverMyReviewsSettings> {
    const startedAt = Date.now();
    try {
      await this.repository.markShown(userId);
      return await this.settings(userId);
    } catch {
      this.logFailure('discover.my_review_settings', startedAt, 'Could not note that the review switch was shown', { userId });
      throw new InternalServerErrorException('Could not note that the review switch was shown');
    }
  }

  /** Notes are only ever sent while this holds, and only then is the reader shown the switch. */
  private async available(): Promise<boolean> {
    return (await this.tastes.get()).enabled && (await this.feel.aiOn());
  }

  async setEnabled(userId: number, enabled: boolean): Promise<DiscoverMyReviewsSettings> {
    const startedAt = Date.now();
    this.logger.debug(`[discover.my_review_settings] [start] userId=${userId} enabled=${enabled} - saving review preference`);
    try {
      await this.repository.setEnabled(userId, enabled);
      if (!enabled) await this.cache.markDue(userId, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
      this.logger.debug(
        `[discover.my_review_settings] [end] userId=${userId} enabled=${enabled} durationMs=${Date.now() - startedAt} - saved review preference`,
      );
      return { enabled, available: await this.available(), shown: true };
    } catch {
      this.logFailure('discover.my_review_settings', startedAt, 'Could not save review preference', { userId });
      throw new InternalServerErrorException('Could not save review preference');
    }
  }

  async *readForUser(userId: number): AsyncGenerator<MyReviewEvidence> {
    let after = 0;
    for (;;) {
      let page: Awaited<ReturnType<MyReviewsRepository['readPage']>>;
      try {
        page = await this.repository.readPage(userId, after, PAGE);
      } catch {
        throw new InternalServerErrorException('Could not read review evidence');
      }
      for (const { bookId, workKey, extraction, vectorModel, vectors } of page) {
        if (!extraction) continue;
        yield {
          bookId,
          workKey,
          ...extraction,
          vectorModel,
          namedVectors: vectors === null ? null : unpackVectors(vectors, extraction.named.length),
        };
      }
      if (page.length < PAGE) return;
      after = page[page.length - 1].bookId;
    }
  }

  async read(): Promise<void> {
    if (this.stopping || this.running) return;
    this.running = true;
    const startedAt = Date.now();
    try {
      if (!(await this.available()) || this.stopping) return;
      const now = Date.now();
      const until = new Date(now + PASS_LEASE_MS);
      if (!(await this.cache.claimLease('feel', 'lease', REVIEW_LEASE, new Date(now), until))) return;
      const pass = { until, requests: 0, queueMarksReadable: true };
      this.held = pass;
      for (const [key, retryAt] of this.retryAt) if (retryAt <= now) this.retryAt.delete(key);
      const scans = this.lastSender === 'rotation' ? (['unread', 'rotation'] as const) : (['rotation', 'unread'] as const);
      for (const scan of scans) {
        if (pass.requests || this.stopping) break;
        if (scan === 'rotation') {
          const rotationStartedAt = Date.now();
          if (rotationStartedAt - this.rotatedAt < PASS_GAP_MS) continue;
          this.rotatedAt = rotationStartedAt;
        }
        try {
          await this.readPass(pass, scan === 'unread', startedAt);
        } finally {
          if (pass.requests) this.lastSender = scan;
        }
      }
    } catch {
      this.logFailure('discover.my_reviews_fill', startedAt, 'Could not finish the private review pass');
    } finally {
      await this.release();
      this.running = false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await this.release();
  }

  private async release(): Promise<void> {
    const pass = this.held;
    this.held = null;
    if (!pass) return;
    const now = Date.now();
    const gap = pass.requests ? PASS_GAP_MS : 0;
    try {
      await this.cache.releaseLease('feel', 'lease', REVIEW_LEASE, pass.until, new Date(now + gap));
    } catch {
      this.logFailure('discover.my_reviews_fill', now, 'Could not give back the review pass');
    }
  }

  private canRequest(pass: ReviewPass): boolean {
    // Leave time for a full provider request and cooldown if the connection limiter held this pass up.
    return !this.stopping && Date.now() + REQUEST_WINDOW_MS < pass.until.getTime();
  }

  private async queueMissing(pass: ReviewPass, missing: Map<string, QueuedFeelBook>): Promise<void> {
    const startedAt = Date.now();
    let queuedAt: Map<string, number>;
    try {
      queuedAt = await this.cache.getMany<number>('feel', RECORD_QUEUE_DOMAIN, [...missing.keys()]);
    } catch {
      pass.queueMarksReadable = false;
      this.logFailure('discover.my_reviews_fill', startedAt, 'Could not read queue marks for private reviews');
      return;
    }
    try {
      const due = [...missing].filter(([key]) => startedAt - (queuedAt.get(key) ?? -Infinity) >= DISCOVER_RETRY_MS);
      if (!due.length || (await this.feel.queue(due.map(([, book]) => book))) <= 0) return;
      await this.cache.setMany('feel', RECORD_QUEUE_DOMAIN, new Map(due.map(([key]) => [key, startedAt])));
    } catch {
      this.logFailure('discover.my_reviews_fill', startedAt, 'Could not queue missing book records for private reviews');
    }
  }

  private async readPass(pass: ReviewPass, unreadOnly: boolean, startedAt: number): Promise<void> {
    let saved = 0;
    const readers = new Set<number>();
    try {
      const page = unreadOnly ? await this.repository.scanUnread(PAGE) : await this.repository.scan(this.after, PAGE);
      if (!page.length) {
        if (!unreadOnly) this.after = START;
        return;
      }
      this.logger.debug(`[discover.my_reviews_fill] [start] books=${page.length} - checking private review evidence`);
      const eligible = page.flatMap((row) => {
        if (!row.note) return [];
        const review = reviewText(row.note);
        return review ? [{ row, review, reviewHash: hashReviewInput(row.note) }] : [];
      });
      const records = eligible.length ? await this.feel.records(eligible.map(({ row }) => row)) : new Map<string, BookRecord>();
      const missing = new Map<string, QueuedFeelBook>();
      for (const { row } of eligible) {
        const key = workKey(row);
        if (!records.has(key)) missing.set(key, missingBook(row));
      }
      if (missing.size && pass.queueMarksReadable && this.canRequest(pass)) await this.queueMissing(pass, missing);
      const model = records.size ? await this.tastes.matchModel() : null;
      let last: ReviewPosition | undefined;
      const sent = () => {
        pass.requests++;
      };
      for (const { row, review, reviewHash } of eligible) {
        if (pass.requests >= REQUESTS_PER_PASS || !this.canRequest(pass)) break;
        last = { userId: row.userId, bookId: row.bookId };
        const retryKey = `${row.userId}:${row.bookId}`;
        if (this.retryAt.has(retryKey)) continue;
        const requestsBefore = pass.requests;
        try {
          const key = workKey(row);
          const record = records.get(key);
          if (!record) continue;
          const context = reviewRecord(record);
          const recordHash = reviewRecordHash(context);
          const input = { ...last, reviewHash, generation: row.generation };
          const current = async () =>
            this.canRequest(pass) && (await this.available()) && (await this.repository.current(input)) && this.canRequest(pass);
          const save = { ...last, workKey: key, recordHash, reviewHash };
          const isCurrent = row.reviewHash === reviewHash && row.recordHash === recordHash && row.savedKey === key;
          let extraction = row.extraction;
          if (!isCurrent) {
            if (!(await this.feel.aiReady(true)) || !this.canRequest(pass)) break;
            const result = await this.ai.extract(reviewPrompt(context, review), current, sent);
            if (result.status === 'outage') {
              this.retryAt.set(retryKey, Date.now() + OUTAGE_RETRY_MS);
              break;
            }
            if (result.status === 'waiting') break;
            if (result.status === 'blocked') {
              this.feel.restAi();
              break;
            }
            const read = result.status === 'ok' ? readReview(result.value, context, review) : null;
            if (read) {
              extraction = read;
              this.failedOnce.delete(retryKey);
              if (!(await this.repository.save(row.generation, { ...save, extraction, vectorModel: null, vectors: null }))) continue;
              saved++;
              readers.add(row.userId);
            } else {
              if (result.status !== 'refused' && this.holdForRetry(retryKey, `${reviewHash}:${recordHash}:${key}`)) continue;
              // Evidence saved for an earlier record is left as it is, and nothing more is asked until the note or the record changes.
              if (await this.repository.save(row.generation, save)) {
                saved++;
                readers.add(row.userId);
              }
              continue;
            }
          }
          const hasVectors = isCurrent && row.vectorModel?.connectionId === model?.connectionId && row.vectorModel?.model === model?.model;
          if (!model || !extraction?.named.length || hasVectors || pass.requests >= REQUESTS_PER_PASS) continue;
          if (Date.now() < this.embedRestUntil) continue;
          if (!(await this.feel.budgetLeft())) break;
          const names = matchNames(row.title, row.seriesName);
          const appeal = extraction.named.map((phrase) => ({ ...phrase, spread: 'few' as const }));
          const { appeal: texts } = matchTexts({ ...record, appeal }, names);
          if (!this.canRequest(pass)) break;
          const vectors = await this.ai.embed(texts, model, current, sent);
          if (vectors.status === 'outage') {
            this.retryAt.set(retryKey, Date.now() + OUTAGE_RETRY_MS);
            break;
          }
          if (vectors.status === 'waiting') break;
          if (vectors.status === 'blocked') {
            this.embedRestUntil = Date.now() + OUTAGE_RETRY_MS;
            break;
          }
          if (vectors.status === 'failed' && this.holdForRetry(retryKey, `${reviewHash}:${recordHash}:${model.connectionId}:${model.model}`))
            continue;
          const packed = vectors.status === 'ok' ? packVectors(vectors.value) : null;
          if (await this.repository.save(row.generation, { ...save, extraction, vectorModel: model, vectors: packed })) {
            saved++;
            readers.add(row.userId);
          }
        } catch (error) {
          if (pass.requests === requestsBefore) throw error;
          this.retryAt.set(retryKey, Date.now() + OUTAGE_RETRY_MS);
          this.logFailure('discover.my_reviews_fill', startedAt, 'Could not process private review', last);
        }
      }
      const scanned = page[page.length - 1];
      const reachedEnd = !last || (last.userId === eligible.at(-1)?.row.userId && last.bookId === eligible.at(-1)?.row.bookId);
      if (!unreadOnly) this.after = reachedEnd ? (page.length < PAGE ? START : { userId: scanned.userId, bookId: scanned.bookId }) : last!;
      this.logger.debug(
        `[discover.my_reviews_fill] [end] durationMs=${Date.now() - startedAt} books=${page.length} requests=${pass.requests} saved=${saved} - checked private review evidence`,
      );
    } finally {
      for (const userId of readers) await this.markReviewBuildDue(userId);
    }
  }

  /** True after a first unusable reply: it is asked once more in an hour. False after the second. */
  private holdForRetry(retryKey: string, asked: string): boolean {
    if (this.failedOnce.get(retryKey) === asked) {
      this.failedOnce.delete(retryKey);
      return false;
    }
    this.failedOnce.set(retryKey, asked);
    this.retryAt.set(retryKey, Date.now() + OUTAGE_RETRY_MS);
    return true;
  }

  private async markReviewBuildDue(userId: number): Promise<void> {
    const startedAt = Date.now();
    try {
      if (await this.hasUnreadReviews(userId)) return;
    } catch {
      this.logFailure('discover.my_reviews_fill', startedAt, 'Could not check for unread private reviews', { userId });
      return;
    }
    try {
      await this.cache.markDue(userId, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
    } catch {
      this.logFailure('discover.my_reviews_fill', startedAt, 'Could not schedule a rebuild after reading private reviews', { userId });
    }
  }

  private async hasUnreadReviews(userId: number): Promise<boolean> {
    let after = { userId, bookId: 0 };
    for (;;) {
      const page = await this.repository.scan(after, PAGE, userId);
      const eligible = page.flatMap((row) =>
        row.note && !this.retryAt.has(`${row.userId}:${row.bookId}`) && reviewText(row.note)
          ? [{ row, key: workKey(row), hash: hashReviewInput(row.note) }]
          : [],
      );
      if (eligible.some(({ row, key, hash }) => row.savedKey !== key || row.reviewHash !== hash)) return true;
      const records = await this.feel.records(eligible.map(({ row }) => row));
      if (
        eligible.some(({ row, key }) => {
          const record = records.get(key);
          return !record || row.recordHash !== reviewRecordHash(reviewRecord(record));
        })
      )
        return true;
      if (page.length < PAGE) return false;
      after = { userId, bookId: page[page.length - 1].bookId };
    }
  }

  private logFailure(event: string, startedAt: number, message: string, ids?: { userId: number; bookId?: number }): void {
    const fields = ids ? ` userId=${ids.userId}${ids.bookId === undefined ? '' : ` bookId=${ids.bookId}`}` : '';
    this.logger.warn(
      `[${event}] [fail]${fields} durationMs=${Date.now() - startedAt} errorClass=ReviewError error="${sanitizeLogValue(message)}" - private review operation failed`,
    );
  }
}

function reviewRecordHash(context: ReturnType<typeof reviewRecord>): string {
  return hashReviewInput(JSON.stringify(context));
}

function missingBook(row: ReviewRow): QueuedFeelBook {
  return {
    title: row.title,
    authors: row.authors,
    description: libraryBlurb(row.description),
    genres: [],
    audibleId: row.audibleId,
    ...(row.goodreadsId && { goodreadsId: row.goodreadsId }),
    own: true,
    queuedWhileOn: true,
  };
}
