import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverLatestOpens, discoverLatestSeen, discoverLatestState } from '../schema/discover.schema';
import type { LatestSeen, LatestStoredCard } from './latest-cards';

export type LatestState = typeof discoverLatestState.$inferSelect;

@Injectable()
export class LatestStateRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async state(userId: number): Promise<LatestState | undefined> {
    const [row] = await this.db.select().from(discoverLatestState).where(eq(discoverLatestState.userId, userId)).limit(1);
    return row;
  }

  async saveState(userId: number, rankedAt: Date, fingerprint: string, cards: LatestStoredCard[], madeSeen: Record<string, string>): Promise<void> {
    await this.db
      .insert(discoverLatestState)
      .values({ userId, rankedAt, fingerprint, cards, madeSeen })
      .onConflictDoUpdate({ target: discoverLatestState.userId, set: { rankedAt, fingerprint, cards, madeSeen } });
  }

  /** Last opened first. */
  async opens(userId: number): Promise<Map<string, Date>> {
    const rows = await this.db
      .select({ cardId: discoverLatestOpens.cardId, openedAt: discoverLatestOpens.openedAt })
      .from(discoverLatestOpens)
      .where(eq(discoverLatestOpens.userId, userId))
      .orderBy(desc(discoverLatestOpens.openedAt))
      .limit(500);
    return new Map(rows.map(({ cardId, openedAt }) => [cardId, openedAt]));
  }

  async markOpened(userId: number, cardId: string, openedAt: Date): Promise<void> {
    await this.db
      .insert(discoverLatestOpens)
      .values({ userId, cardId, openedAt })
      .onConflictDoUpdate({ target: [discoverLatestOpens.userId, discoverLatestOpens.cardId], set: { openedAt } });
  }

  /**
   * Records lists and books not seen before and returns what is known of each card. A card first seen while
   * nothing has been seen yet is a baseline one. A book keeps the time it was first seen: existing keys win.
   * `seen` dates a book its list had before it could be matched, so it does not count as added.
   */
  async see(cards: { id: string; entries: string[]; seen?: Record<string, string> }[], now: Date): Promise<Map<string, LatestSeen>> {
    if (!cards.length) return new Map();
    const table = discoverLatestSeen;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bookorbit.discover.latest_seen'))`);
      const ids = cards.map(({ id }) => id);
      const known = new Map((await tx.select().from(table).where(inArray(table.cardId, ids))).map((row) => [row.cardId, row]));
      const baseline = !known.size && !(await tx.select({ id: table.cardId }).from(table).limit(1)).length;
      const at = now.toISOString();
      const result = new Map<string, LatestSeen>();
      for (const { id, entries, seen } of cards) {
        const row = known.get(id);
        const fresh = entries.filter((key) => !row?.entries[key]);
        if (row && !fresh.length) {
          result.set(id, row);
          continue;
        }
        const additions = Object.fromEntries(fresh.map((key) => [key, seen?.[key] && seen[key] < at ? seen[key] : at]));
        const merged = { ...additions, ...row?.entries };
        if (row)
          await tx
            .update(table)
            .set({ entries: merged })
            .where(and(eq(table.cardId, id)));
        else await tx.insert(table).values({ cardId: id, firstSeenAt: now, baseline, entries: merged }).onConflictDoNothing();
        result.set(id, row ? { ...row, entries: merged } : { firstSeenAt: now, baseline, entries: merged });
      }
      return result;
    });
  }
}
