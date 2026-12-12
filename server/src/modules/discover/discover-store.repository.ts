import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import type { BuildResult } from './discover-builder.service';
import type { DiscoverCache, DiscoverCacheKind } from './discover-cache';
import { DISCOVER_CACHE_TTL_MS } from './discover.constants';
import type { BuiltSection } from './pipeline/pick-scoring';
import type { WorkRef } from './pipeline/work-identity';
import { discoverDismissals, discoverProviderCache, discoverUserState } from './schema/discover.schema';

const BUILD_INTERVAL_MS = 24 * 60 * 60 * 1000;
const CLAIM_LEASE_MINUTES = 60;

export interface DiscoverUserState extends Omit<typeof discoverUserState.$inferSelect, 'sections'> {
  sections: BuiltSection[] | null;
}

@Injectable()
export class DiscoverStoreRepository implements DiscoverCache {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    const cache = discoverProviderCache;
    const cutoff = new Date(Date.now() - DISCOVER_CACHE_TTL_MS);
    const [row] = await this.db
      .select({ payload: cache.payload })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), eq(cache.key, key), gt(cache.fetchedAt, cutoff)));
    return row && (JSON.parse(row.payload) as T);
  }

  async set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    const cache = discoverProviderCache;
    const payload = JSON.stringify(value);
    const fetchedAt = new Date();
    await this.db
      .insert(cache)
      .values({ kind, domain, key, payload, fetchedAt })
      .onConflictDoUpdate({
        target: [cache.kind, cache.domain, cache.key],
        set: { payload: sql`excluded.payload`, fetchedAt: sql`excluded.fetched_at` },
      });
  }

  async purgeCache(before: Date): Promise<void> {
    await this.db.delete(discoverProviderCache).where(lt(discoverProviderCache.fetchedAt, before));
  }

  async getState(userId: number): Promise<DiscoverUserState | null> {
    const [row] = await this.db.select().from(discoverUserState).where(eq(discoverUserState.userId, userId));
    if (!row) return null;
    return { ...row, sections: row.sections === null ? null : (JSON.parse(row.sections) as BuiltSection[]) };
  }

  async saveBuild(userId: number, result: BuildResult, startedAt: Date, at: Date): Promise<void> {
    const state = discoverUserState;
    const sections = result.state === 'ready' ? JSON.stringify(result.sections) : null;
    const generatedAt = result.state === 'source_off' ? null : at;
    const dueAt = new Date(at.getTime() + BUILD_INTERVAL_MS);
    await this.db
      .insert(state)
      .values({ userId, state: result.state, sections, generatedAt, attemptedAt: at, dueAt })
      .onConflictDoUpdate({
        target: state.userId,
        set: {
          state: result.state,
          ...(result.state === 'source_off' ? {} : { sections, generatedAt }),
          attemptedAt: at,
          // A claim advances due_at by the lease. Only a different due time can represent a new change.
          dueAt: sql`case
            when ${state.dueAt} > ${startedAt.toISOString()}::timestamptz
              and ${state.dueAt} is distinct from ${state.attemptedAt} + make_interval(mins => ${CLAIM_LEASE_MINUTES})
            then least(${state.dueAt}, excluded.due_at)
            else excluded.due_at
          end`,
        },
      });
  }

  async recordFailure(userId: number, retryAt: Date, at: Date): Promise<void> {
    await this.db.update(discoverUserState).set({ attemptedAt: at, dueAt: retryAt }).where(eq(discoverUserState.userId, userId));
  }

  async markDue(userId: number, at: Date): Promise<void> {
    const state = discoverUserState;
    await this.db
      .update(state)
      .set({ dueAt: at })
      .where(and(eq(state.userId, userId), or(isNull(state.dueAt), gt(state.dueAt, at))));
  }

  async deferDue(userIds: number[], at: Date): Promise<void> {
    if (userIds.length === 0) return;
    const state = discoverUserState;
    await this.db.update(state).set({ dueAt: at }).where(inArray(state.userId, userIds));
  }

  async clearDue(userId: number, inactiveBefore: Date): Promise<void> {
    const state = discoverUserState;
    await this.db
      .update(state)
      .set({ dueAt: null })
      .where(and(eq(state.userId, userId), or(isNull(state.lastViewedAt), lt(state.lastViewedAt, inactiveBefore))));
  }

  async markViewed(userId: number, at: Date, scheduleIdle: boolean): Promise<void> {
    const state = discoverUserState;
    await this.db
      .insert(state)
      .values({ userId, state: 'needs_seeds', lastViewedAt: at })
      .onConflictDoUpdate({
        target: state.userId,
        set: {
          lastViewedAt: sql`greatest(${state.lastViewedAt}, excluded.last_viewed_at)`,
          ...(scheduleIdle
            ? {
                dueAt: sql`case
                  when ${state.dueAt} is null and ${state.attemptedAt} is not null then excluded.last_viewed_at
                  else ${state.dueAt}
                end`,
              }
            : {}),
        },
      });
  }

  async takeDue(now: Date, limit: number): Promise<number[]> {
    if (limit <= 0) return [];

    const state = discoverUserState;
    const retryAt = new Date(now.getTime() + CLAIM_LEASE_MINUTES * 60 * 1000);
    const { rows } = await this.db.execute<Pick<typeof state.$inferSelect, 'userId'>>(sql`
      with due as (
        select user_id
        from ${state}
        where due_at <= ${now.toISOString()}::timestamptz
        order by due_at, user_id
        limit ${limit}
        for update skip locked
      )
      update ${state}
      set due_at = ${retryAt.toISOString()}::timestamptz, attempted_at = ${now.toISOString()}::timestamptz
      from due
      where ${state.userId} = due.user_id
      returning ${state.userId} as "userId"
    `);
    return rows.map(({ userId }) => userId);
  }

  async dismissals(userId: number, createdBefore?: Date): Promise<({ workKey: string } & WorkRef)[]> {
    const table = discoverDismissals;
    return this.db
      .select({ workKey: table.workKey, title: table.title, authors: table.authors })
      .from(table)
      .where(and(eq(table.userId, userId), createdBefore ? lt(table.createdAt, createdBefore) : undefined));
  }

  async addDismissal(userId: number, work: { workKey: string } & WorkRef): Promise<void> {
    const table = discoverDismissals;
    await this.db
      .insert(table)
      .values({ ...work, userId })
      .onConflictDoNothing({ target: [table.userId, table.workKey] });
  }

  async removeDismissal(userId: number, workKey: string): Promise<void> {
    const table = discoverDismissals;
    await this.db.delete(table).where(and(eq(table.userId, userId), eq(table.workKey, workKey)));
  }
}
