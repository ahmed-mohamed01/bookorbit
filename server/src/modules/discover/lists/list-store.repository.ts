import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNotNull, isNull, like, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import type { CoverCheckState } from '../pipeline/cover-check';
import type { BuiltItem } from '../pipeline/pick-scoring';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { discoverListBudget, discoverLists } from '../schema/discover.schema';
import { goodreadsRequestBlock, type GoodreadsBudgetState } from './goodreads-budget';
import { GuardianClient } from './guardian.client';
import type { ListSource, ParsedList } from './list-book';
import { HARDCOVER_TRENDING_ID } from './hardcover-lists.parser';
import {
  GUARDIAN_YEARS,
  HARDCOVER_STALE_MS,
  LIST_DAY_MS,
  LIST_REFRESH_LEASE_MS,
  NPR_REQUEST_SPACING_MS,
  RANKING_CHOICE_YEARS,
  RANKING_NPR_YEARS,
} from './list.config';

export interface ListDetail extends BuiltItem, CoverCheckState {
  catalog?: DiscoverTitle;
  /** When to look the book up again: set when a provider was down or none knew it, as award books are. Never sent. */
  retryAt?: string;
}

export interface StoredList extends ParsedList {
  details: (ListDetail | null)[];
  refreshedAt: Date;
}

export interface ListClaim {
  listId: string;
  source: ListSource;
  at: Date;
}

/** Which kinds of work a caller can still do: provider lookups, Google cover judgements, or both. */
export interface ListWork {
  lookups: boolean;
  covers: boolean;
}
// Kept in step with needsCoverSearch and needsCoverCheck in pipeline/cover-check.ts.
const LOOKUP_DUE_PATH =
  '@ == null || @.retryAt <= $now || (!(exists(@.coverSought)) && (!(exists(@.coverUrl)) || @.coverUrl == null || @.coverUrl like_regex "^https://books[.]google[.]com/books/content") && (!(exists(@.retryAt)) || @.retryAt <= $now))';
const COVER_DUE_PATH =
  '(!(exists(@.coverChecked ? (@ == 3))) && @.coverUrl like_regex "^https://" && (!(exists(@.coverRetryAt)) || @.coverRetryAt <= $now))';

@Injectable()
export class ListStoreRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase,
    @Optional() private readonly config?: ProviderConfigService,
    @Optional() private readonly guardian?: GuardianClient,
  ) {}

  async goodreadsEnabled(now = new Date(), forVotes = false): Promise<boolean> {
    const [{ goodreads }, budget] = await Promise.all([
      this.config?.getConfig() ?? { goodreads: { enabled: true } },
      this.db.select().from(discoverListBudget).where(eq(discoverListBudget.source, 'goodreads')),
    ]);
    const state = budget[0]?.state;
    if (!goodreads.enabled || (state?.disabledUntil ?? 0) > now.getTime()) return false;
    return !forVotes || !state || !goodreadsRequestBlock(state, now.getTime());
  }

  async withBudget<T>(update: (state: GoodreadsBudgetState | undefined) => { state: GoodreadsBudgetState; result: T }): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bookorbit.discover.goodreads'))`);
      const table = discoverListBudget;
      const [row] = await tx.select().from(table).where(eq(table.source, 'goodreads'));
      const { state, result } = update(row?.state);
      await tx.insert(table).values({ source: 'goodreads', state }).onConflictDoUpdate({ target: table.source, set: { state } });
      return result;
    });
  }

  /** Hardcover lists show only while its metadata provider is on with a key, as they are refreshed only then. */
  async hardcoverEnabled(): Promise<boolean> {
    const config = await this.config?.getConfig();
    return !!config?.hardcover.enabled && !!config.hardcover.apiKey.trim();
  }

  /** Every current list in the window, however old, with all Guardian round-ups. Shelves are never browsed. */
  async browse(now = new Date()): Promise<StoredList[]> {
    const [goodreads, hardcover] = await Promise.all([this.goodreadsEnabled(now), this.hardcoverEnabled()]);
    return this.read(this.currentFilter(now, goodreads, false, hardcover));
  }

  async current(now = new Date(), profile: 'ranking' | 'page' = 'ranking'): Promise<StoredList[]> {
    const [goodreads, hardcover] = await Promise.all([this.goodreadsEnabled(now), this.hardcoverEnabled()]);
    const table = discoverLists;
    const current = this.currentFilter(now, goodreads, profile === 'ranking', hardcover);
    const guardian = await this.db
      .select({ listId: table.listId })
      .from(table)
      .where(and(current, eq(table.source, 'guardian')))
      .orderBy(desc(table.publishedAt))
      .limit(1);
    const filter = and(
      current,
      or(
        sql`${table.source} <> 'guardian'`,
        inArray(
          table.listId,
          guardian.map(({ listId }) => listId),
        ),
      ),
    );
    if (profile === 'ranking') {
      // The store keeps years back to each source's first, but "For you" reads only the recent ones.
      const year = now.getUTCFullYear();
      const recent = or(
        sql`${table.source} not in ('npr', 'goodreads_choice')`,
        and(eq(table.source, 'npr'), gt(table.year, year - RANKING_NPR_YEARS)),
        and(eq(table.source, 'goodreads_choice'), gt(table.year, year - RANKING_CHOICE_YEARS)),
      );
      return this.read(and(filter, recent));
    }

    // Only fetch payloads for the newest year of each row family. A stale newest year gives way to the one before it.
    const years = await this.db
      .select({ listId: table.listId, year: table.year, source: table.source })
      .from(table)
      .where(
        and(
          current,
          or(
            eq(table.source, 'npr'),
            goodreads ? eq(table.source, 'goodreads_choice') : undefined,
            eq(table.listId, HARDCOVER_TRENDING_ID),
            inArray(
              table.listId,
              guardian.map(({ listId }) => listId),
            ),
          ),
        ),
      );
    const grouped = new Map<string, typeof years>();
    for (const list of years) {
      const family =
        list.source === 'npr'
          ? (list.listId.split(':').at(-1) ?? '')
          : list.source === 'goodreads_choice'
            ? /(?:nonfiction|history)$/.test(list.listId)
              ? 'choice-nonfiction'
              : 'choice-sff'
            : list.source === 'hardcover'
              ? 'hardcover'
              : 'guardian';
      const existing = grouped.get(family);
      if (!existing || (existing[0].year ?? 0) < (list.year ?? 0)) grouped.set(family, [list]);
      else if (existing[0].year === list.year) existing.push(list);
    }
    return this.read(
      and(
        filter,
        inArray(
          table.listId,
          [...grouped.values()].flatMap((family) => family.map(({ listId }) => listId)),
        ),
      ),
    );
  }

  private currentFilter(now: Date, goodreads: boolean, shelves: boolean, hardcover: boolean): SQL | undefined {
    const table = discoverLists;
    return and(
      isNotNull(table.refreshedAt),
      or(isNull(table.failedSince), gt(table.failedSince, new Date(now.getTime() - 30 * LIST_DAY_MS))),
      or(
        eq(table.source, 'npr'),
        goodreads ? or(eq(table.source, 'goodreads_choice'), shelves ? eq(table.source, 'goodreads_shelf') : undefined) : undefined,
        this.guardian?.enabled ? eq(table.source, 'guardian') : undefined,
        hardcover ? and(eq(table.source, 'hardcover'), gt(table.refreshedAt, new Date(now.getTime() - HARDCOVER_STALE_MS))) : undefined,
      ),
    );
  }

  /** The newest list, other than those passed over, that still has books nobody has looked up. Shelves are never shown, so theirs stay that way. */
  async nextUnmatched(passed: string[] = [], now = new Date(), want: ListWork = { lookups: true, covers: true }): Promise<StoredList | undefined> {
    const due = [want.lookups && LOOKUP_DUE_PATH, want.covers && COVER_DUE_PATH].filter(Boolean).join(' || ');
    if (!due) return undefined;
    const table = discoverLists;
    const [next] = await this.db
      .select({ listId: table.listId })
      .from(table)
      .where(
        and(
          isNotNull(table.refreshedAt),
          or(
            inArray(table.source, ['npr', 'goodreads_choice', 'guardian']),
            // A stale Hardcover list is no longer shown, so its books are not worth a lookup.
            and(eq(table.source, 'hardcover'), gt(table.refreshedAt, new Date(now.getTime() - HARDCOVER_STALE_MS))),
          ),
          sql`jsonb_path_exists(${table.details}, ${sql.raw(`'$[*] ? (${due})'`)}, ${JSON.stringify({ now: now.toISOString() })}::jsonb)`,
          passed.length ? notInArray(table.listId, passed) : undefined,
        ),
      )
      .orderBy(
        sql`coalesce(${table.year}, extract(year from ${table.publishedAt})) desc nulls last`,
        sql`${table.publishedAt} desc nulls last`,
        table.listId,
      )
      .limit(1);
    return next && (await this.saved([next.listId]))[0];
  }

  /** Writes nothing when the list was refreshed meanwhile, since its books may have moved. */
  async saveDetails({ listId, refreshedAt, details }: StoredList): Promise<void> {
    const table = discoverLists;
    await this.db
      .update(table)
      .set({ details })
      .where(and(eq(table.listId, listId), eq(table.refreshedAt, refreshedAt)));
  }

  async forEvaluation(): Promise<StoredList[]> {
    return this.read();
  }

  async saved(ids: string[]): Promise<StoredList[]> {
    return ids.length ? this.read(inArray(discoverLists.listId, ids)) : [];
  }

  private async read(filter?: SQL): Promise<StoredList[]> {
    const table = discoverLists;
    const rows = await this.db
      .select()
      .from(table)
      .where(and(isNotNull(table.refreshedAt), filter));
    return rows.flatMap(({ refreshedAt, publishedAt, ...row }) =>
      refreshedAt ? [{ ...row, refreshedAt, publishedAt: publishedAt?.toISOString() ?? null }] : [],
    );
  }

  async claim(jobs: { id: string; source: ListSource }[], now: Date): Promise<ListClaim | null> {
    const table = discoverLists;
    const leaseUntil = new Date(now.getTime() + LIST_REFRESH_LEASE_MS);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bookorbit.discover.list_refresh'))`);
      const rows = await tx
        .select({ id: table.listId, dueAt: table.dueAt, leaseUntil: table.leaseUntil, attemptedAt: table.attemptedAt, source: table.source })
        .from(table)
        .where(
          or(
            inArray(
              table.listId,
              jobs.map(({ id }) => id),
            ),
            gt(table.leaseUntil, now),
          ),
        );
      if (rows.some((row) => row.leaseUntil && row.leaseUntil > now)) return null;
      const due = new Map(rows.map(({ id, dueAt }) => [id, dueAt]));
      const nprWait = rows.some(
        ({ source, attemptedAt }) => source === 'npr' && attemptedAt && now.getTime() - attemptedAt.getTime() < NPR_REQUEST_SPACING_MS,
      );
      const next = jobs.find(({ id, source }) => (!nprWait || source !== 'npr') && (due.get(id)?.getTime() ?? 0) <= now.getTime());
      if (!next) return null;

      // Guardian must keep its daily reservation even if the process dies during the request.
      const dueAt = next.source === 'guardian' ? new Date(now.getTime() + LIST_DAY_MS) : leaseUntil;
      const values = { attemptedAt: now, dueAt, leaseUntil };
      await tx
        .insert(table)
        .values({ ...values, listId: next.id, source: next.source, title: '', url: '', books: [], details: [] })
        .onConflictDoUpdate({ target: table.listId, set: values });
      return { listId: next.id, source: next.source, at: now };
    });
  }

  async finish(claim: ListClaim, lists: StoredList[], expected: string[], dueAt: Date): Promise<void> {
    const table = discoverLists;
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(table)
        .set({ dueAt, leaseUntil: null })
        .where(and(eq(table.listId, claim.listId), eq(table.attemptedAt, claim.at)))
        .returning({ listId: table.listId });
      if (!row) return;

      for (const list of lists) {
        const values = {
          ...list,
          publishedAt: list.publishedAt ? new Date(list.publishedAt) : null,
          dueAt,
          attemptedAt: claim.at,
          failedSince: null,
        };
        await tx.insert(table).values(values).onConflictDoUpdate({ target: table.listId, set: values });
      }

      const missing = expected.filter((id) => !lists.some((list) => list.listId === id));
      if (claim.source === 'guardian' && lists.length === 0) {
        await tx
          .update(table)
          .set({ attemptedAt: claim.at, dueAt, failedSince: sql`coalesce(${table.failedSince}, ${claim.at.toISOString()}::timestamptz)` })
          .where(and(eq(table.source, 'guardian'), isNotNull(table.refreshedAt)));
      }
      for (const listId of missing) {
        await tx
          .update(table)
          .set({ attemptedAt: claim.at, dueAt, failedSince: sql`coalesce(${table.failedSince}, ${claim.at.toISOString()}::timestamptz)` })
          .where(eq(table.listId, listId));
      }
      // A list that has left Hardcover's most liked is no longer refreshed, so it goes once it is stale.
      if (claim.source === 'hardcover' && lists.length) {
        await tx
          .delete(table)
          .where(
            and(
              eq(table.source, 'hardcover'),
              isNotNull(table.refreshedAt),
              lte(table.refreshedAt, new Date(claim.at.getTime() - HARDCOVER_STALE_MS)),
            ),
          );
      }
      if (claim.source === 'guardian' && lists.length) {
        await tx
          .delete(table)
          .where(
            and(
              eq(table.source, 'guardian'),
              isNotNull(table.refreshedAt),
              lte(table.publishedAt, new Date(Date.now() - GUARDIAN_YEARS * 365 * LIST_DAY_MS)),
            ),
          );
      }
    });
  }

  async prune(firstNprYear: number, firstChoiceYear: number): Promise<void> {
    const table = discoverLists;
    const family = (source: ListSource, prefix: string, year: number) =>
      and(
        eq(table.source, source),
        or(like(table.listId, `${prefix}:%`), like(table.listId, `refresh:${prefix}:%`)),
        sql`split_part(replace(${table.listId}, 'refresh:', ''), ':', 2) < ${String(year)}`,
      );
    await this.db.delete(table).where(or(family('npr', 'npr', firstNprYear), family('goodreads_choice', 'goodreads-choice', firstChoiceYear)));
  }
}
