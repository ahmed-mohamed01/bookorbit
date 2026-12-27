import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverRedditReads as reads } from '../schema/discover.schema';

export function redditReadMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

@Injectable()
export class RedditReadsRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async reserve(month: string, cap: number): Promise<boolean> {
    const rows = await this.db
      .insert(reads)
      .values({ month, reads: 1 })
      .onConflictDoUpdate({
        target: reads.month,
        set: { reads: sql`${reads.reads} + 1`, updatedAt: sql`now()` },
        setWhere: and(lt(reads.reads, cap), isNull(reads.stoppedReason)),
      })
      .returning({ reads: reads.reads });
    return rows.length > 0;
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
