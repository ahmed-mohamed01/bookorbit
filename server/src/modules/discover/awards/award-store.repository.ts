import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { DISCOVER_IDLE_MS } from '../discover.constants';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { discoverAwards, discoverUserState } from '../schema/discover.schema';
import { AWARDS, type AwardId } from './award.config';

const CLAIM_LEASE_MS = 60 * 60 * 1000;

export interface AwardItem {
  item: BuiltItem;
  /** Whether a provider knew the book. One that did not is searched for again. */
  matched: boolean;
}

export interface StoredAward {
  awardId: AwardId;
  year: number;
  items: AwardItem[];
  refreshedAt: Date;
}

@Injectable()
export class AwardStoreRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async current(since: Date): Promise<StoredAward[]> {
    return this.select().where(gte(discoverAwards.refreshedAt, since)).then(decode);
  }

  async find(id: AwardId): Promise<StoredAward | null> {
    const rows = await this.select().where(and(eq(discoverAwards.awardId, id), isNotNull(discoverAwards.refreshedAt)));
    return decode(rows)[0] ?? null;
  }

  async takeDue(now: Date): Promise<AwardId | null> {
    const table = discoverAwards;
    // A lock needs a row, so an award that has none yet gets one that is due now.
    await this.db
      .insert(table)
      .values(AWARDS.map(({ id }) => ({ awardId: id, dueAt: now })))
      .onConflictDoNothing();

    const ids = AWARDS.map(({ id }) => id);
    const viewedSince = new Date(now.getTime() - DISCOVER_IDLE_MS);
    const leaseEnd = new Date(now.getTime() + CLAIM_LEASE_MS);
    const { rows } = await this.db.execute<{ awardId: AwardId }>(sql`
      with due as (
        select award_id
        from ${table}
        where ${inArray(sql`award_id`, ids)}
          and due_at <= ${now.toISOString()}::timestamptz
          and exists (select 1 from ${discoverUserState} where last_viewed_at >= ${viewedSince.toISOString()}::timestamptz)
        order by due_at, award_id
        limit 1
        for update skip locked
      )
      update ${table}
      set due_at = ${leaseEnd.toISOString()}::timestamptz, attempted_at = ${now.toISOString()}::timestamptz
      from due
      where ${table.awardId} = due.award_id
      returning ${table.awardId} as "awardId"
    `);
    return rows[0]?.awardId ?? null;
  }

  async save({ awardId, year, items, refreshedAt }: StoredAward, dueAt: Date): Promise<void> {
    const result = { year, items: JSON.stringify(items), refreshedAt, dueAt };
    await this.db
      .insert(discoverAwards)
      .values({ awardId, ...result })
      .onConflictDoUpdate({ target: discoverAwards.awardId, set: result });
  }

  async recordFailure(id: AwardId, retryAt: Date): Promise<void> {
    await this.db.update(discoverAwards).set({ dueAt: retryAt }).where(eq(discoverAwards.awardId, id));
  }

  private select() {
    const { awardId, year, items, refreshedAt } = discoverAwards;
    return this.db.select({ awardId, year, items, refreshedAt }).from(discoverAwards);
  }
}

type AwardRow = Pick<typeof discoverAwards.$inferSelect, 'awardId' | 'year' | 'items' | 'refreshedAt'>;

function decode(rows: AwardRow[]): StoredAward[] {
  return rows.flatMap(({ awardId, year, items, refreshedAt }) =>
    year === null || items === null || refreshedAt === null ? [] : [{ awardId, year, items: JSON.parse(items) as AwardItem[], refreshedAt }],
  );
}
