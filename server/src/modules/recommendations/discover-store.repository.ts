import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, lt, lte, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import {
  bookGenres,
  bookMetadata,
  books,
  bookSeries,
  bookSeriesMemberships,
  bookTags,
  genres,
  tags,
  userLibraryAccess,
  users,
} from '../../db/schema';
import type { BookAnchorEvidence } from './web/web-book-anchors';
import type { BuildResult } from './discover-builder.service';
import {
  cacheTtlMs,
  KEPT_CACHE_KINDS,
  KEPT_FOUND_CACHE_KINDS,
  longestTtlMs,
  type DiscoverCache,
  type DiscoverCacheKind,
  type LongTextField,
} from './discover-cache';
import { DISCOVER_CLAIM_LEASE_MS, DISCOVER_MAX_BUILD_AGE_MS, DISCOVER_RETRY_MS, DISCOVER_SOURCE_FAILURE_RETRY_MS } from './discover.constants';
import { isStandIn, knownYear } from './pipeline/listed-year';
import type { BuiltSection } from './pipeline/pick-scoring';
import { SAVED_TASTE_PAGE_PATTERN } from './picking/taste-row-ids';
import type { DismissedWork } from './pipeline/dismissed-work';
import type { LikedWork } from './pipeline/liked-work';
import { discoverDismissals, discoverLikes, discoverProviderCache, discoverUserState } from './schema/discover.schema';

/** Picks are rebuilt weekly; rating, finishing or dismissing a book asks for a rebuild sooner. */
const BUILD_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const CLAIM_LEASE_MINUTES = DISCOVER_CLAIM_LEASE_MS / 60_000;
// A deferred user keeps the time of the claim, so the wait can start as late as the end of the lease.
const LONGEST_HOLD_SECONDS = (DISCOVER_CLAIM_LEASE_MS + DISCOVER_SOURCE_FAILURE_RETRY_MS) / 1000;

export interface DiscoverUserState extends Omit<typeof discoverUserState.$inferSelect, 'sections'> {
  sections: BuiltSection[] | null;
}

/** Picks built before Audible's stand-in listings were recognized may hold one until the next build. */
function withoutStandIns(sections: BuiltSection[]): BuiltSection[] {
  return sections.flatMap((section) => {
    const items = section.items.flatMap((item) => (isStandIn(item) ? [] : [{ ...item, year: knownYear(item.year) }]));
    return items.length || !section.items.length ? [{ ...section, items }] : [];
  });
}

@Injectable()
export class DiscoverStoreRepository implements DiscoverCache {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    return (await this.getMany<T>(kind, domain, [key])).get(key);
  }

  async getMany<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    if (keys.length === 0) return found;
    const cache = discoverProviderCache;
    const now = Date.now();
    const cutoff = new Date(now - longestTtlMs(kind));
    const rows = await this.db
      .select({ key: cache.key, payload: cache.payload, fetchedAt: cache.fetchedAt })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), inArray(cache.key, keys), gt(cache.fetchedAt, cutoff)));
    for (const { key, payload, fetchedAt } of rows) {
      const value = JSON.parse(payload) as T;
      if (now - fetchedAt.getTime() < cacheTtlMs(kind, value)) found.set(key, value);
    }
    return found;
  }

  /**
   * As getMany, with the value at each of these paths, where there is one, read as an empty array: a check that needs none
   * of them reads no large payload.
   */
  async getManyEmptied<T>(kind: DiscoverCacheKind, domain: string, keys: string[], paths: readonly (readonly string[])[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    if (keys.length === 0) return found;
    const cache = discoverProviderCache;
    const now = Date.now();
    const cutoff = new Date(now - longestTtlMs(kind));
    // Emptied in the database, so the large arrays are never sent to the server or parsed.
    const payload = paths.reduce<SQL>(
      (value, path) => sql`jsonb_set(${value}, ${`{${path.join(',')}}`}::text[], '[]'::jsonb, false)`,
      sql`${cache.payload}::jsonb`,
    );
    const rows = await this.db
      .select({ key: cache.key, payload: sql<string>`(${payload})::text`, fetchedAt: cache.fetchedAt })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), inArray(cache.key, keys), gt(cache.fetchedAt, cutoff)));
    for (const { key, payload: text, fetchedAt } of rows) {
      const value = JSON.parse(text) as T;
      if (now - fetchedAt.getTime() < cacheTtlMs(kind, value)) found.set(key, value);
    }
    return found;
  }

  /** Which of these keys hold a value at any of the paths, found in the database: no payload is loaded. */
  async keysWithAny(kind: DiscoverCacheKind, domain: string, keys: string[], paths: readonly (readonly string[])[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const cache = discoverProviderCache;
    const present = paths.map((path) => sql`(${cache.payload}::jsonb #> ${`{${path.join(',')}}`}::text[]) is not null`);
    const rows = await this.db
      .select({ key: cache.key })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), inArray(cache.key, keys), or(...present)));
    return new Set(rows.map(({ key }) => key));
  }

  /** Returns keys with a string of the requested length in at least one list item. */
  async keysWithLongText(kind: DiscoverCacheKind, domain: string, keys: string[], { list, field, minLength }: LongTextField): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const cache = discoverProviderCache;
    const items = sql`${cache.payload}::jsonb -> ${list}::text`;
    const text = sql`item.value ->> ${field}::text`;
    const length = sql`char_length(${text})`;
    // PostgreSQL counts code points. A supplementary character counts twice in JavaScript's string length.
    const supplementary = '[\u{10000}-\u{10ffff}]';
    const hasLongText = sql`exists (
      select 1
      from jsonb_array_elements(case when jsonb_typeof(${items}) = 'array' then ${items} else '[]'::jsonb end) as item(value)
      where jsonb_typeof(item.value -> ${field}::text) = 'string'
        and case
          when ${length} >= ${minLength} then true
          when ${length} * 2 < ${minLength} then false
          else ${length} + regexp_count((${text}) collate "C", ${supplementary}) >= ${minLength}
        end
    )`;
    const cutoff = new Date(Date.now() - longestTtlMs(kind));
    const rows = await this.db
      .select({ key: cache.key })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), inArray(cache.key, keys), gt(cache.fetchedAt, cutoff), hasLongText));
    return new Set(rows.map(({ key }) => key));
  }

  /** Saved keys in key order, a page at a time: `after` is the last key of the page before, or ''. */
  async keysAfter(kind: DiscoverCacheKind, domain: string, after: string, limit: number): Promise<string[]> {
    const cache = discoverProviderCache;
    const rows = await this.db
      .select({ key: cache.key })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), gt(cache.key, after)))
      .orderBy(cache.key)
      .limit(limit);
    return rows.map(({ key }) => key);
  }

  async countKeys(kind: DiscoverCacheKind, domain: string): Promise<number> {
    const cache = discoverProviderCache;
    return this.db.$count(cache, and(eq(cache.kind, kind), eq(cache.domain, domain)));
  }

  async set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    await this.setMany(kind, domain, new Map([[key, value]]));
  }

  async setMany(kind: DiscoverCacheKind, domain: string, values: ReadonlyMap<string, unknown>): Promise<void> {
    if (values.size === 0) return;
    const cache = discoverProviderCache;
    const fetchedAt = new Date();
    await this.db
      .insert(cache)
      .values([...values].map(([key, value]) => ({ kind, domain, key, payload: JSON.stringify(value), fetchedAt })))
      .onConflictDoUpdate({
        target: [cache.kind, cache.domain, cache.key],
        set: { payload: sql`excluded.payload`, fetchedAt: sql`excluded.fetched_at` },
      });
  }

  /** Saves a waiting row whose time is when it is due. One that waits already stays as it is. */
  async addDue(kind: DiscoverCacheKind, domain: string, key: string, value: unknown, at: Date): Promise<void> {
    const cache = discoverProviderCache;
    await this.db
      .insert(cache)
      .values({ kind, domain, key, payload: JSON.stringify(value), fetchedAt: at })
      .onConflictDoNothing({ target: [cache.kind, cache.domain, cache.key] });
  }

  /** The waiting row due longest. The primary key bounds the read to this domain's rows, and one is returned. */
  async nextDue<T>(kind: DiscoverCacheKind, domain: string, now: Date): Promise<{ key: string; value: T } | undefined> {
    const cache = discoverProviderCache;
    const [row] = await this.db
      .select({ key: cache.key, payload: cache.payload })
      .from(cache)
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), lte(cache.fetchedAt, now)))
      .orderBy(cache.fetchedAt, cache.key)
      .limit(1);
    return row && { key: row.key, value: JSON.parse(row.payload) as T };
  }

  /** Makes a waiting row due at another time. One removed meanwhile stays removed. */
  async putOffDue(kind: DiscoverCacheKind, domain: string, key: string, value: unknown, at: Date): Promise<void> {
    const cache = discoverProviderCache;
    await this.db
      .update(cache)
      .set({ payload: JSON.stringify(value), fetchedAt: at })
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), eq(cache.key, key)));
  }

  async removeDue(kind: DiscoverCacheKind, domain: string, key: string): Promise<void> {
    const cache = discoverProviderCache;
    await this.db.delete(cache).where(and(eq(cache.kind, kind), eq(cache.domain, domain), eq(cache.key, key)));
  }

  /**
   * Takes a lease held in one cache row until `until`, if no other process holds it at `now`. The row's time is the
   * lease's end, so it is never read as a cached answer and the purge leaves it while it is in use.
   */
  async claimLease(kind: DiscoverCacheKind, domain: string, key: string, now: Date, until: Date): Promise<boolean> {
    const cache = discoverProviderCache;
    const rows = await this.db
      .insert(cache)
      .values({ kind, domain, key, payload: 'null', fetchedAt: until })
      .onConflictDoUpdate({ target: [cache.kind, cache.domain, cache.key], set: { fetchedAt: until }, where: lte(cache.fetchedAt, now) })
      .returning({ key: cache.key });
    return rows.length > 0;
  }

  /** Ends a lease taken with `claimLease`, leaving it held until `next`. Does nothing once another process holds it. */
  async releaseLease(kind: DiscoverCacheKind, domain: string, key: string, held: Date, next: Date): Promise<void> {
    const cache = discoverProviderCache;
    await this.db
      .update(cache)
      .set({ fetchedAt: next })
      .where(and(eq(cache.kind, kind), eq(cache.domain, domain), eq(cache.key, key), eq(cache.fetchedAt, held)));
  }

  /** Deletes entries older than `before`, except the kinds kept until they are replaced. */
  async purgeCache(before: Date): Promise<void> {
    const cache = discoverProviderCache;
    await this.db
      .delete(cache)
      .where(
        and(
          lt(cache.fetchedAt, before),
          notInArray(cache.kind, [...KEPT_CACHE_KINDS]),
          or(ne(cache.kind, KEPT_FOUND_CACHE_KINDS[0]), eq(cache.payload, 'null')),
        ),
      );
  }

  /** Saved build summaries of readers who opened Discover since `since`, most recent first. */
  async recentSummaries(since: Date, limit: number): Promise<(NonNullable<DiscoverUserState['summary']> & { userId: number })[]> {
    const state = discoverUserState;
    const rows = await this.db
      .select({ userId: state.userId, summary: state.summary })
      .from(state)
      .where(and(gt(state.lastViewedAt, since), sql`${state.summary} is not null`))
      .orderBy(desc(state.lastViewedAt))
      .limit(limit);
    return rows.flatMap(({ userId, summary }) => (summary ? [{ ...summary, userId }] : []));
  }

  async bookAnchorEvidence(anchors: { userId: number; bookId: number }[]): Promise<BookAnchorEvidence[]> {
    if (!anchors.length) return [];
    const member = bookSeriesMemberships;
    const access = (user: SQL) => sql`(
      exists (select 1 from ${users} where ${users.id} = ${user} and ${users.isSuperuser})
      or exists (
        select 1 from ${userLibraryAccess}
        where ${userLibraryAccess.userId} = ${user} and ${userLibraryAccess.libraryId} = ${books.libraryId}
      )
    )`;
    const { rows } = await this.db.execute<BookAnchorEvidence>(sql`
      with anchors as (
        select wanted.position, wanted.user_id, ${books.id} as book_id, first_series.series_id
        from jsonb_to_recordset(${JSON.stringify(anchors.map(({ userId, bookId }, index) => ({ user_id: userId, book_id: bookId, position: index })))}::jsonb)
          as wanted(user_id int, book_id int, position int)
        inner join ${books} on ${books.id} = wanted.book_id
        left join lateral (
          select ${member.seriesId} from ${member}
          where ${member.bookId} = ${books.id}
          order by ${member.displayOrder}, ${member.seriesId}
          limit 1
        ) first_series on true
        where ${books.status} = 'present' and ${access(sql`wanted.user_id`)}
      )
      select anchors.position, ${bookSeries.name} as "seriesName",
        (evidence.book_id = anchors.book_id) as "isAnchor", ${bookMetadata.subtitle} as subtitle,
        array(
          select ${genres.name} from ${bookGenres} inner join ${genres} on ${genres.id} = ${bookGenres.genreId}
          where ${bookGenres.bookId} = evidence.book_id
          union
          select ${tags.name} from ${bookTags} inner join ${tags} on ${tags.id} = ${bookTags.tagId}
          where ${bookTags.bookId} = evidence.book_id
        ) as labels
      from anchors
      left join ${bookSeries} on ${bookSeries.id} = anchors.series_id
      cross join lateral (
        select anchors.book_id
        union all
        (
          select ${member.bookId} from ${member}
          inner join ${books} on ${books.id} = ${member.bookId}
          where ${member.seriesId} = anchors.series_id and ${member.bookId} <> anchors.book_id
            and ${books.status} = 'present' and ${access(sql`anchors.user_id`)}
          order by ${member.bookId}
          limit 48
        )
      ) evidence
      left join ${bookMetadata} on ${bookMetadata.bookId} = evidence.book_id
    `);
    return rows;
  }

  async getState(userId: number): Promise<DiscoverUserState | null> {
    const [row] = await this.db.select().from(discoverUserState).where(eq(discoverUserState.userId, userId));
    if (!row) return null;
    return { ...row, sections: row.sections === null ? null : withoutStandIns(JSON.parse(row.sections) as BuiltSection[]) };
  }

  async saveBuild(userId: number, result: BuildResult, startedAt: Date, at: Date): Promise<void> {
    const state = discoverUserState;
    const sections = result.state === 'ready' ? JSON.stringify(result.sections) : null;
    // A page that needs seeds has nothing learned; null clears the last ready build's line.
    const summary = result.state === 'ready' ? result.summary : result.state === 'needs_seeds' ? null : undefined;
    const generatedAt = result.state === 'source_off' ? null : at;
    const dueAt = new Date(at.getTime() + BUILD_INTERVAL_MS);
    const oldestShown = new Date(at.getTime() - DISCOVER_MAX_BUILD_AGE_MS);
    const shown = sql`${state.sections} <> '[]' and ${state.generatedAt} > ${oldestShown.toISOString()}::timestamptz`;
    const replaces = result.state === 'ready' && result.replacesTastePage === true;
    // A page made by taste gives way only to one with rows: an empty one is tried again after the wait for a failure.
    const andNoTastePage = replaces && result.sections.length ? sql` and ${state.sections} !~ ${SAVED_TASTE_PAGE_PATTERN}` : sql``;
    const nextDue =
      replaces && !result.sections.length
        ? sql`case when ${shown} and ${state.sections} ~ ${SAVED_TASTE_PAGE_PATTERN} then ${new Date(at.getTime() + DISCOVER_RETRY_MS).toISOString()}::timestamptz else excluded.due_at end`
        : sql`excluded.due_at`;
    const unlessUnanswered = (column: typeof state.sections | typeof state.generatedAt | typeof state.summary, built: SQL) =>
      result.state === 'ready' && result.noAnswers ? sql`case when ${shown}${andNoTastePage} then ${column} else ${built} end` : built;
    await this.db
      .insert(state)
      .values({ userId, state: result.state, sections, summary, generatedAt, attemptedAt: at, dueAt })
      .onConflictDoUpdate({
        target: state.userId,
        set: {
          state: result.state,
          ...(result.state === 'source_off'
            ? {}
            : {
                // A kept build keeps the summary that describes it.
                ...(summary !== undefined
                  ? { summary: result.state === 'ready' && result.noAnswers ? unlessUnanswered(state.summary, sql`excluded.summary`) : summary }
                  : {}),
                sections: unlessUnanswered(state.sections, sql`excluded.sections`),
                generatedAt: unlessUnanswered(state.generatedAt, sql`excluded.generated_at`),
              }),
          attemptedAt: at,
          // A claim advances due_at by the lease. Only a different due time can represent a new change.
          dueAt: sql`case
            when ${state.dueAt} > ${startedAt.toISOString()}::timestamptz
              and ${state.dueAt} is distinct from ${state.attemptedAt} + make_interval(mins => ${CLAIM_LEASE_MINUTES})
            then least(${state.dueAt}, ${nextDue})
            else ${nextDue}
          end`,
        },
      });
  }

  async saveReorderedSections(userId: number, generatedAt: Date, sections: BuiltSection[]): Promise<void> {
    const state = discoverUserState;
    await this.db
      .update(state)
      .set({ sections: JSON.stringify(sections) })
      .where(and(eq(state.userId, userId), eq(state.generatedAt, generatedAt), eq(state.state, 'ready')));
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

  /** Brings every waiting reader's build forward; readers who stopped visiting stay idle, and a failure hold is kept. */
  async markAllDue(at: Date): Promise<void> {
    const state = discoverUserState;
    await this.db
      .update(state)
      .set({ dueAt: at })
      .where(
        and(
          gt(state.dueAt, at),
          sql`(${state.dueAt} between ${state.attemptedAt} and ${state.attemptedAt} + make_interval(secs => ${LONGEST_HOLD_SECONDS})) is not true`,
        ),
      );
  }

  /**
   * Schedules a build for a reader who is waiting, without repeating a running one or cutting short the wait after a failure.
   * False when nothing was scheduled.
   */
  async requestBuild(userId: number, at: Date): Promise<boolean> {
    const state = discoverUserState;
    const rows = await this.db
      .update(state)
      .set({ dueAt: at })
      .where(
        and(
          eq(state.userId, userId),
          or(isNull(state.dueAt), gt(state.dueAt, at)),
          sql`(${state.dueAt} between ${state.attemptedAt} and ${state.attemptedAt} + make_interval(secs => ${LONGEST_HOLD_SECONDS})) is not true`,
        ),
      )
      .returning({ userId: state.userId });
    return rows.length > 0;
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
    const retryAt = new Date(now.getTime() + DISCOVER_CLAIM_LEASE_MS);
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

  async dismissals(userId: number, createdBefore?: Date): Promise<({ workKey: string; createdAt: Date } & DismissedWork)[]> {
    const table = discoverDismissals;
    return this.db
      .select({ workKey: table.workKey, title: table.title, authors: table.authors, seriesName: table.seriesName, createdAt: table.createdAt })
      .from(table)
      .where(and(eq(table.userId, userId), createdBefore ? lt(table.createdAt, createdBefore) : undefined));
  }

  /** The reader's liked books, newest first. */
  async likes(userId: number, limit?: number): Promise<LikedWork[]> {
    const table = discoverLikes;
    const query = this.db
      .select({
        workKey: table.workKey,
        title: table.title,
        authors: table.authors,
        seriesName: table.seriesName,
        audibleId: table.audibleId,
        createdAt: table.createdAt,
      })
      .from(table)
      .where(eq(table.userId, userId))
      .orderBy(desc(table.createdAt), table.workKey);
    return limit === undefined ? query : query.limit(limit);
  }

  async addLike(userId: number, work: Omit<LikedWork, 'createdAt'>): Promise<void> {
    const table = discoverLikes;
    await this.db
      .insert(table)
      .values({ ...work, userId })
      .onConflictDoUpdate({
        target: [table.userId, table.workKey],
        set: {
          seriesName: sql`coalesce(excluded.series_name, ${table.seriesName})`,
          audibleId: sql`coalesce(excluded.audible_id, ${table.audibleId})`,
        },
      });
  }

  async removeLike(userId: number, workKey: string): Promise<void> {
    const table = discoverLikes;
    await this.db.delete(table).where(and(eq(table.userId, userId), eq(table.workKey, workKey)));
  }
}
