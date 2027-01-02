import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, isNull, like, lt, lte, notLike, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverProviderCache as cache, discoverRedditReads as reads } from '../schema/discover.schema';

export const REDDIT_REVIEW_PROGRESS = 'reddit-book-reviews-progress';
export const REDDIT_RESERVED_PROGRESS_PREFIX = 'monthly:';

export function redditReadMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function bookCounter(key: string): string {
  return `review-book:${key}`;
}

type ReviewStop = 'month' | 'reviews' | 'background' | 'daily' | 'work';
type ReviewWork = { key: string; cap: number; started: Date };

class ReviewReservationDenied extends Error {
  constructor(readonly reason: ReviewStop) {
    super(reason);
  }
}

@Injectable()
export class RedditReadsRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async reserve(month: string, cap: number): Promise<boolean> {
    return (await this.increment(this.db, month, cap)) > 0;
  }

  async reserveReview(
    month: string,
    cap: number,
    reviewCap: number,
    daily?: { key: string; cap: number },
    work?: ReviewWork,
    backgroundCap?: number,
  ): Promise<'reserved' | ReviewStop> {
    if (reviewCap <= 0) return 'reviews';
    if (daily && daily.cap <= 0) return 'daily';
    try {
      await this.db.transaction(async (tx) => {
        if (!(await this.increment(tx, month, cap))) throw new ReviewReservationDenied('month');
        if (!(await this.increment(tx, `reviews:${month}`, backgroundCap ?? reviewCap))) {
          throw new ReviewReservationDenied(backgroundCap === undefined ? 'reviews' : 'background');
        }
        const workReads = work ? await this.reserveWork(tx, work) : 1;
        if (!workReads) throw new ReviewReservationDenied('work');
        if (workReads === 1 && daily && !(await this.increment(tx, daily.key, daily.cap))) throw new ReviewReservationDenied('daily');
      });
      return 'reserved';
    } catch (error) {
      if (error instanceof ReviewReservationDenied) return error.reason;
      throw error;
    }
  }

  /** Which of these books already had a review read since this time. */
  async booksReadSince(keys: string[], since: Date): Promise<Set<string>> {
    if (!keys.length) return new Set();
    const rows = await this.db
      .select({ key: reads.month })
      .from(reads)
      .where(and(inArray(reads.month, keys.map(bookCounter)), gte(reads.updatedAt, since)));
    const found = new Set(rows.map(({ key }) => key));
    return new Set(keys.filter((key) => found.has(bookCounter(key))));
  }

  private reserveWork(db: Pick<NodePgDatabase, 'insert'>, { key, cap, started }: ReviewWork): Promise<number> {
    const period = new Date(started);
    period.setUTCHours(0, 0, 0, 0);
    return this.increment(db, bookCounter(key), cap, period);
  }

  private async increment(db: Pick<NodePgDatabase, 'insert'>, month: string, cap: number, period?: Date): Promise<number> {
    if (cap <= 0) return 0;
    const expired = period && lt(reads.updatedAt, period);
    const next = sql`${reads.reads} + 1`;
    const rows = await db
      .insert(reads)
      .values({ month, reads: 1 })
      .onConflictDoUpdate({
        target: reads.month,
        set: { reads: expired ? sql`case when ${expired} then 1 else ${next} end` : next, updatedAt: sql`now()` },
        setWhere: and(or(expired, lt(reads.reads, cap)), isNull(reads.stoppedReason)),
      })
      .returning({ reads: reads.reads });
    return rows[0]?.reads ?? 0;
  }

  async pruneReviewProgress(cutoff: Date, reservedCutoff = cutoff): Promise<void> {
    const reserved = `${REDDIT_RESERVED_PROGRESS_PREFIX}%`;
    const expired = and(
      eq(cache.kind, 'feel'),
      eq(cache.domain, REDDIT_REVIEW_PROGRESS),
      or(and(lte(cache.fetchedAt, cutoff), notLike(cache.key, reserved)), and(lte(cache.fetchedAt, reservedCutoff), like(cache.key, reserved))),
    );
    const batch = this.db.select({ key: cache.key }).from(cache).where(expired).orderBy(cache.key).limit(100);
    await this.db.delete(cache).where(and(expired, inArray(cache.key, batch)));
  }

  async stopForCredit(month: string): Promise<void> {
    await this.db
      .update(reads)
      .set({ stoppedReason: 'credit', updatedAt: sql`now()` })
      .where(eq(reads.month, month));
  }

  async get(month: string): Promise<{ reads: number; stopped: 'credit' | null }> {
    const [row] = await this.db.select({ reads: reads.reads, stopped: reads.stoppedReason }).from(reads).where(eq(reads.month, month));
    return row ?? { reads: 0, stopped: null };
  }
}
