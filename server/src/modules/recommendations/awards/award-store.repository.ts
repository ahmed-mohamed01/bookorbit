import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import type * as schema from '../../../db/schema';
import { DISCOVER_IDLE_MS } from '../discover.constants';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { discoverAwards, discoverAwardYears, discoverUserState } from '../schema/discover.schema';
import { knownYear } from '../pipeline/listed-year';
import {
  AWARD_DAY_MS,
  listedBook,
  nextAttempt,
  yearItems,
  type AwardBookDetail,
  type AwardCatalogBook,
  type AwardCatalogYear,
  type AwardYear,
} from './award-year';
import type { AwardBook } from './award-parser';
import { AWARD_LANGUAGE, AWARDS, type AwardId } from './award.config';

/** A held lease stops every other award lookup, so one left by a process that died must end soon. Saving a book renews it. */
export const CLAIM_LEASE_MS = 15 * 60 * 1000;
/** Whatever state a year is left in, it waits this long, so it cannot hold up the others. */
export const HISTORY_RECLAIM_MS = 10 * 60 * 1000;
const ids = AWARDS.map(({ id }) => id);
const historyFields = {
  awardId: discoverAwardYears.awardId,
  year: discoverAwardYears.year,
  books: discoverAwardYears.books,
  details: discoverAwardYears.details,
};

export interface ClaimedAwardYear extends AwardYear {
  awardId: AwardId;
  leaseUntil: Date;
}

function recentView(now: Date) {
  const viewedSince = new Date(now.getTime() - DISCOVER_IDLE_MS);
  return sql`exists (select 1 from ${discoverUserState} where last_viewed_at >= ${viewedSince.toISOString()}::timestamptz)`;
}

async function claimLock(db: Pick<NodePgDatabase, 'execute'>): Promise<boolean> {
  // Both claim paths must see the other's committed lease before deciding which work may start.
  const { rows } = await db.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('bookorbit.discover.awards')) as locked`);
  return rows[0]?.locked === true;
}

export interface AwardItem {
  item: BuiltItem;
  /** Whether a provider knew the book. One that did not is searched for again. */
  matched: boolean;
  /** Set when a provider failed during the last search, so the book may lack details and is searched for again. */
  failed?: true;
  /** Set once the cover was judged real, so a saved Google Books cover is judged only once. */
  coverChecked?: true | 2 | 3;
  /** Set once a book matched without a cover was looked up again, so that happens once. */
  coverSought?: true;
  /** Covers judged placeholders for this book. */
  rejectedCovers?: string[];
}

export interface OlderYear {
  year: number;
  /** When the page first gave this year, as an ISO time. */
  since: string;
}

export interface StoredAward {
  awardId: AwardId;
  year: number;
  items: AwardItem[];
  refreshedAt: Date;
  /** An older year that the page has gone back to, until it has lasted long enough to be believed. */
  older?: OlderYear;
}

@Injectable()
export class AwardStoreRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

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

    const stamp = now.toISOString();
    const leaseEnd = new Date(now.getTime() + CLAIM_LEASE_MS);
    return this.db.transaction(async (tx) => {
      if (!(await claimLock(tx))) return null;
      const { rows } = await tx.execute<{ awardId: AwardId }>(sql`
      with due as (
        select award_id
        from ${table}
        where ${inArray(sql`award_id`, ids)}
          and due_at <= ${stamp}::timestamptz
          and ${recentView(now)}
          and not exists (select 1 from ${discoverAwardYears} where lease_until > ${stamp}::timestamptz)
        order by due_at, award_id
        limit 1
        for update skip locked
      )
      update ${table}
      set due_at = ${leaseEnd.toISOString()}::timestamptz, attempted_at = ${stamp}::timestamptz
      from due
      where ${table.awardId} = due.award_id
      returning ${table.awardId} as "awardId"
    `);
      return rows[0]?.awardId ?? null;
    });
  }

  async save({ awardId, year, items, refreshedAt, older }: StoredAward, dueAt: Date, earlier?: AwardYear[]): Promise<void> {
    const books = items.map((entry) => ({ ...listedBook(entry), audibleId: entry.item.audibleId, isbn13: entry.item.isbn13 }));
    const result = { year, items: JSON.stringify(older ? { items, older } : items), refreshedAt, dueAt, books };
    const saveLatest = (db: Pick<NodePgDatabase, 'insert'>) =>
      db
        .insert(discoverAwards)
        .values({ awardId, ...result })
        .onConflictDoUpdate({ target: discoverAwards.awardId, set: result });
    if (!earlier) {
      await saveLatest(this.db);
      return;
    }

    const table = discoverAwardYears;
    const rows = earlier.filter((entry) => entry.year < year).map((entry) => ({ awardId, ...entry, nextAttemptAt: nextAttempt(entry, refreshedAt) }));
    await this.db.transaction(async (tx) => {
      await tx.delete(table).where(and(eq(table.awardId, awardId), gte(table.year, year)));
      if (rows.length) {
        await tx
          .insert(table)
          .values(rows)
          .onConflictDoUpdate({
            target: [table.awardId, table.year],
            set: { books: sql`excluded.books`, details: sql`excluded.details`, nextAttemptAt: sql`excluded.next_attempt_at` },
            setWhere: sql`(${table.books}, ${table.details}) is distinct from (excluded.books, excluded.details)`,
          });
      }
      await saveLatest(tx);
    });
  }

  async takeHistoryDue(now: Date): Promise<ClaimedAwardYear | null> {
    const table = discoverAwardYears;
    const stamp = now.toISOString();
    const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);
    // A process that dies with the claim leaves others a turn before the same year can come back.
    const afterLease = new Date(leaseUntil.getTime() + HISTORY_RECLAIM_MS);
    const untried = sql`jsonb_path_exists(details, '$[*] ? (@ == null)')`;
    return this.db.transaction(async (tx) => {
      if (!(await claimLock(tx))) return null;
      const { rows } = await tx.execute<Omit<ClaimedAwardYear, 'leaseUntil'>>(sql`
        with due as (
          select award_id, year
          from ${table}
          where ${inArray(sql`award_id`, ids)}
            and next_attempt_at <= ${stamp}::timestamptz
            and ${recentView(now)}
            and not exists (
              select 1 from ${discoverAwards}
              where ${inArray(sql`award_id`, ids)}
                and (due_at <= ${stamp}::timestamptz or due_at = attempted_at + make_interval(secs => ${CLAIM_LEASE_MS / 1000}))
            )
            and not exists (
              select 1 from ${table} where lease_until > ${stamp}::timestamptz or outage_until > ${stamp}::timestamptz
            )
          order by ${untried} desc, case when ${untried} then null else next_attempt_at end, year desc, award_id
          limit 1
          for update skip locked
        )
        update ${table}
        set lease_until = ${leaseUntil.toISOString()}::timestamptz, next_attempt_at = ${afterLease.toISOString()}::timestamptz
        from due
        where ${table.awardId} = due.award_id and ${table.year} = due.year
        returning ${table.awardId} as "awardId", ${table.year}, ${table.books}, ${table.details}
      `);
      return rows[0] ? { ...rows[0], leaseUntil } : null;
    });
  }

  /** Saves the year's details and renews the claim's lease. Returns false when another process holds the year. */
  async saveHistoryProgress(claim: ClaimedAwardYear, now: Date, outageUntil?: Date): Promise<boolean> {
    const table = discoverAwardYears;
    const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);
    const rows = await this.db
      .update(table)
      .set({
        details: claim.details,
        leaseUntil,
        // Others get a full day after the pause before the year that caused it, or it could cause each next one.
        nextAttemptAt: outageUntil ? new Date(outageUntil.getTime() + AWARD_DAY_MS) : nextAttempt(claim, now),
        ...(outageUntil ? { outageUntil } : {}),
      })
      .where(
        and(
          eq(table.awardId, claim.awardId),
          eq(table.year, claim.year),
          eq(table.leaseUntil, claim.leaseUntil),
          sql`${table.leaseUntil} > clock_timestamp()`,
        ),
      )
      .returning({ year: table.year });
    if (!rows.length) return false;
    claim.leaseUntil = leaseUntil;
    return true;
  }

  async releaseHistory({ awardId, year, leaseUntil }: ClaimedAwardYear, now: Date): Promise<void> {
    const table = discoverAwardYears;
    const earliest = new Date(now.getTime() + HISTORY_RECLAIM_MS).toISOString();
    await this.db
      .update(table)
      .set({
        leaseUntil: null,
        // A year with nothing left to look up has no next attempt and keeps none.
        nextAttemptAt: sql`case when ${table.nextAttemptAt} < ${earliest}::timestamptz then ${earliest}::timestamptz else ${table.nextAttemptAt} end`,
      })
      .where(and(eq(table.awardId, awardId), eq(table.year, year), eq(table.leaseUntil, leaseUntil)));
  }

  async history(id?: AwardId, years?: number[]): Promise<(AwardYear & { awardId: AwardId })[]> {
    const table = discoverAwardYears;
    return this.db
      .select(historyFields)
      .from(table)
      .where(and(id ? eq(table.awardId, id) : inArray(table.awardId, ids), years && inArray(table.year, years)))
      .orderBy(desc(table.year));
  }

  async historyCatalog(id?: AwardId, includeIdentifiers = false, from?: number, limit?: number): Promise<AwardCatalogYear[]> {
    const table = discoverAwardYears;
    const books = includeIdentifiers
      ? sql<AwardCatalogBook[]>`(
      select jsonb_agg(book || jsonb_build_object(
        'audibleId', ${table.details}->(position::integer - 1)->'metadata'->'audibleId',
        'isbn13', ${table.details}->(position::integer - 1)->'metadata'->'isbn13'
      ) order by position)
      from jsonb_array_elements(${table.books}) with ordinality as listed(book, position)
    )`
      : table.books;
    const query = this.db
      .select({ awardId: table.awardId, year: table.year, books })
      .from(table)
      .where(and(id ? eq(table.awardId, id) : inArray(table.awardId, ids), from === undefined ? undefined : sql`${table.year} <= ${from}::bigint`))
      .orderBy(desc(table.year));
    return limit === undefined ? query : query.limit(limit);
  }

  async latestCatalog(id?: AwardId): Promise<AwardCatalogYear[]> {
    const table = discoverAwards;
    return this.db
      .select({
        awardId: table.awardId,
        year: sql<number>`${table.year}`,
        books: sql<AwardCatalogBook[]>`${table.books}`,
      })
      .from(table)
      .where(
        and(id ? eq(table.awardId, id) : inArray(table.awardId, ids), isNotNull(table.refreshedAt), isNotNull(table.year), isNotNull(table.books)),
      );
  }

  /** The saved provider details of the award books with these exact titles, newest year first. */
  async matchedItems(titles: string[]): Promise<AwardItem[]> {
    if (!titles.length) return [];
    const table = discoverAwardYears;
    const wanted = new Set(titles);
    const [latest, history] = await Promise.all([
      this.select()
        .where(and(inArray(discoverAwards.awardId, ids), isNotNull(discoverAwards.refreshedAt)))
        .then(decode),
      this.db.execute<{ year: number; book: AwardBook; detail: AwardBookDetail }>(sql`
        select ${table.year} as year, listed.book, ${table.details}->(listed.position::integer - 1) as detail
        from ${table}, jsonb_array_elements(${table.books}) with ordinality as listed(book, position)
        where ${inArray(table.awardId, ids)}
          and listed.book->>'title' in (select jsonb_array_elements_text(${JSON.stringify(titles)}::jsonb))
          and jsonb_typeof(${table.details}->(listed.position::integer - 1)->'metadata') = 'object'
        order by ${table.year} desc, ${table.awardId}
      `),
    ]);
    return [
      ...latest.flatMap(({ items }) => items.filter(({ item, matched }) => matched && wanted.has(item.title))),
      ...history.rows.flatMap(({ year, book, detail }) => yearItems({ year, books: [book], details: [detail] })),
    ];
  }

  /** Years saved before Discover judged Google Books covers have none due, so the ones holding such a cover are made due. */
  async scheduleCoverChecks(now: Date): Promise<void> {
    const table = discoverAwardYears;
    await this.db
      .update(table)
      .set({ nextAttemptAt: now })
      .where(
        and(
          inArray(table.awardId, ids),
          sql`(${table.nextAttemptAt} is null or ${table.nextAttemptAt} > ${now.toISOString()}::timestamptz)`,
          sql`jsonb_path_exists(${table.details}, '$[*] ? ((!(exists(@.coverChecked ? (@ == 3))) && @.metadata.coverUrl like_regex "^https://" && (!(exists(@.coverRetryAt)) || @.coverRetryAt <= $now)) || (!(exists(@.coverSought)) && (@.metadata.coverUrl == null || @.metadata.coverUrl like_regex "^https://books[.]google[.]com/books/content") && (!(exists(@.retryAt)) || @.retryAt == null)))', ${JSON.stringify({ now: now.toISOString() })}::jsonb)`,
        ),
      );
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
  return rows.flatMap(({ awardId, year, items, refreshedAt }) => {
    if (year === null || items === null || refreshedAt === null) return [];
    const saved = JSON.parse(items) as AwardItem[] | { items: AwardItem[]; older: OlderYear };
    const { items: entries, older } = Array.isArray(saved) ? { items: saved, older: undefined } : saved;
    return [
      {
        awardId,
        year,
        // Items saved before awards had a language lack one.
        items: entries.map((entry) => ({ ...entry, item: { ...entry.item, year: knownYear(entry.item.year), language: AWARD_LANGUAGE } })),
        refreshedAt,
        ...(older ? { older } : {}),
      },
    ];
  });
}
