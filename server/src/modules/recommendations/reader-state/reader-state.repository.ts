import type { DiscoveryMute, DiscoveryMuteKind } from '@bookorbit/types';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoveryDismissals, discoveryMutes, discoverySaved, type StoredDiscoveryWork } from '../../../db/schema';
import { discoveryStateCleanup } from '../../discover/discover.repository';
import { shownWorkKey, workKey } from '../pipeline/work-identity';
import { BROWSE_SHOW_ALL_PAGE_SIZE as PAGE_SIZE } from '../discover.constants';
import { discoverDismissals, discoverLikes, discoverSavedBooks, discoverSavedLists, type SavedListSnapshot } from '../schema/discover.schema';
import { writeReaderState } from './reader-state-log';
import { AUDIBLE_ID, muteKey, upstreamHash, upstreamWorkKey, type ReaderWork } from './reader-work';

type BookRow = Pick<
  typeof discoverSavedBooks.$inferSelect,
  'title' | 'authors' | 'seriesName' | 'seriesIndex' | 'coverUrl' | 'audibleId' | 'workKey'
> & {
  at: string;
};

function storedWork(work: ReaderWork): StoredDiscoveryWork | null {
  if (!work.audibleId || !AUDIBLE_ID.test(work.audibleId)) return null;
  return {
    workKey: upstreamWorkKey(work),
    title: work.title,
    authors: work.authors,
    coverUrl: null,
    coverShape: 'square',
    links: [{ source: 'audible', id: work.audibleId }],
    ...(work.seriesName ? { seriesName: work.seriesName } : {}),
    ...(work.seriesIndex ? { seriesIndex: work.seriesIndex } : {}),
  };
}

async function deleteByUpstreamHash(tx: Pick<NodePgDatabase, 'delete'>, userId: number, hash: string, kind: 'saved' | 'hidden'): Promise<void> {
  const table = kind === 'saved' ? discoverSavedBooks : discoverDismissals;
  await tx.delete(table).where(and(eq(table.userId, userId), eq(table.upstreamHash, hash)));
}

/** Rows from before the upstream hash was stored match by their work key alone. */
async function deleteByWork(tx: Pick<NodePgDatabase, 'delete'>, userId: number, hash: string, key: string, kind: 'saved' | 'hidden'): Promise<void> {
  const table = kind === 'saved' ? discoverSavedBooks : discoverDismissals;
  await tx.delete(table).where(and(eq(table.userId, userId), or(eq(table.upstreamHash, hash), eq(table.workKey, key))));
}

@Injectable()
export class ReaderStateRepository implements OnModuleInit {
  private readonly logger = new Logger(ReaderStateRepository.name);

  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  onModuleInit(): void {
    discoveryStateCleanup.set(this.db, deleteByUpstreamHash);
  }

  saveBook(userId: number, work: ReaderWork & { workKey: string }): Promise<void> {
    const hash = upstreamHash(work);
    const upstream = storedWork(work);
    const table = discoverSavedBooks;
    const { workKey, title, authors, seriesName, seriesIndex, coverUrl, audibleId } = work;
    return writeReaderState(this.logger, 'save_book', userId, async () => {
      await this.db.transaction(async (tx) => {
        await tx
          .insert(table)
          .values({ userId, workKey, title, authors, seriesName, seriesIndex, coverUrl, audibleId: upstream ? audibleId : null, upstreamHash: hash })
          .onConflictDoUpdate({
            target: [table.userId, table.workKey],
            set: {
              seriesName: sql`coalesce(excluded.series_name, ${table.seriesName})`,
              seriesIndex: sql`coalesce(excluded.series_index, ${table.seriesIndex})`,
              coverUrl: sql`coalesce(excluded.cover_url, ${table.coverUrl})`,
              audibleId: sql`coalesce(excluded.audible_id, ${table.audibleId})`,
            },
          });
        if (upstream) {
          await tx
            .insert(discoverySaved)
            .values({ userId, workHash: hash, work: upstream })
            .onConflictDoUpdate({ target: [discoverySaved.userId, discoverySaved.workHash], set: { work: upstream } });
        }
        await tx.delete(discoveryDismissals).where(and(eq(discoveryDismissals.userId, userId), eq(discoveryDismissals.workHash, hash)));
        await deleteByWork(tx, userId, hash, workKey, 'hidden');
      });
    });
  }

  hideBook(userId: number, work: ReaderWork & { workKey: string }): Promise<void> {
    const hash = upstreamHash(work);
    const upstream = storedWork(work);
    const table = discoverDismissals;
    return writeReaderState(this.logger, 'hide_book', userId, async () => {
      await this.db.transaction(async (tx) => {
        await tx
          .insert(table)
          .values({ ...work, userId, upstreamHash: hash })
          .onConflictDoUpdate({
            target: [table.userId, table.workKey],
            set: {
              upstreamHash: hash,
              seriesName: sql`coalesce(excluded.series_name, ${table.seriesName})`,
              coverUrl: sql`coalesce(excluded.cover_url, ${table.coverUrl})`,
            },
          });
        await tx
          .insert(discoveryDismissals)
          .values({ userId, workHash: hash, reason: 'hidden', work: upstream })
          .onConflictDoUpdate({
            target: [discoveryDismissals.userId, discoveryDismissals.workHash],
            set: { reason: 'hidden', work: sql`coalesce(excluded.work, ${discoveryDismissals.work})` },
          });
        await tx.delete(discoverySaved).where(and(eq(discoverySaved.userId, userId), eq(discoverySaved.workHash, hash)));
        await deleteByWork(tx, userId, hash, work.workKey, 'saved');
        await tx.delete(discoverLikes).where(and(eq(discoverLikes.userId, userId), eq(discoverLikes.workKey, work.workKey)));
      });
    });
  }

  removeBook(userId: number, key: string, kind: 'saved' | 'hidden'): Promise<void> {
    const fork = kind === 'saved' ? discoverSavedBooks : discoverDismissals;
    const upstream = kind === 'saved' ? discoverySaved : discoveryDismissals;
    return writeReaderState(this.logger, kind === 'saved' ? 'unsave_book' : 'unhide_book', userId, async () => {
      await this.db.transaction(async (tx) => {
        const byHash = key.length === 64;
        const byKey = eq(fork.workKey, key);
        const [row] = byHash
          ? []
          : await tx
              .select({ hash: fork.upstreamHash, title: fork.title, authors: fork.authors })
              .from(fork)
              .where(and(eq(fork.userId, userId), byKey));
        const hash = byHash ? key : row ? (row.hash ?? upstreamHash(row)) : await this.findUpstreamHash(tx, upstream, userId, key);
        if (!hash) return;
        const byUpstreamHash = eq(fork.upstreamHash, hash);
        await tx.delete(fork).where(and(eq(fork.userId, userId), byHash ? byUpstreamHash : or(byKey, byUpstreamHash)));
        await tx.delete(upstream).where(and(eq(upstream.userId, userId), eq(upstream.workHash, hash)));
      });
    });
  }

  private async findUpstreamHash(
    db: Pick<NodePgDatabase, 'select'>,
    table: typeof discoverySaved | typeof discoveryDismissals,
    userId: number,
    key: string,
  ): Promise<string | undefined> {
    // Feed items have fork keys even when the reader saved them from an upstream shelf.
    let after = '';
    for (;;) {
      const rows = await db
        .select({ hash: table.workHash, work: table.work })
        .from(table)
        .where(and(eq(table.userId, userId), isNotNull(table.work), gt(table.workHash, after)))
        .orderBy(table.workHash)
        .limit(500);
      const match = rows.find(({ work }) => work?.title && (workKey(work) === key || shownWorkKey(work) === key));
      if (match) return match.hash;
      if (rows.length < 500) return;
      after = rows[rows.length - 1].hash;
    }
  }

  async upstreamFilters(userId: number) {
    const rows = await this.db.execute<{ kind: 'hidden' | DiscoveryMuteKind; key: string }>(sql`
      select 'hidden' as kind, work_hash as key from ${discoveryDismissals} where user_id = ${userId}
      union all
      select kind, key from ${discoveryMutes} where user_id = ${userId} and kind in ('author', 'series')
    `);
    const keys = { hidden: new Set<string>(), author: new Set<string>(), series: new Set<string>() };
    for (const { kind, key } of rows.rows) keys[kind].add(key);
    return (work: ReaderWork) =>
      (keys.hidden.size > 0 && keys.hidden.has(upstreamHash(work))) ||
      (keys.author.size > 0 && work.authors.some((author) => keys.author.has(muteKey(author)))) ||
      (keys.series.size > 0 && keys.series.has(muteKey(work.seriesName ?? '')));
  }

  mutes(userId: number): Promise<DiscoveryMute[]> {
    return this.db
      .select({ kind: discoveryMutes.kind, name: discoveryMutes.name })
      .from(discoveryMutes)
      .where(eq(discoveryMutes.userId, userId))
      .orderBy(desc(discoveryMutes.createdAt), discoveryMutes.kind, discoveryMutes.key);
  }

  async unmute(userId: number, kind: DiscoveryMuteKind, name: string): Promise<void> {
    await this.db
      .delete(discoveryMutes)
      .where(and(eq(discoveryMutes.userId, userId), eq(discoveryMutes.kind, kind), eq(discoveryMutes.key, muteKey(name))));
  }

  async savedBooks(userId: number, works: (ReaderWork & { workKey: string })[]): Promise<(work: ReaderWork & { workKey: string }) => boolean> {
    if (!works.length) return () => false;
    const keys = [...new Set(works.map(({ workKey }) => workKey))];
    const hashes = [...new Set(works.map(upstreamHash))];
    const table = discoverSavedBooks;
    const result = await this.db.execute<{ workKey: string | null; hash: string }>(sql`
      select work_key as "workKey", upstream_hash as hash from ${table}
      where user_id = ${userId} and (
        work_key in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
        or upstream_hash in (select jsonb_array_elements_text(${JSON.stringify(hashes)}::jsonb))
      )
      union all
      select null, work_hash from ${discoverySaved}
      where user_id = ${userId} and work_hash in (select jsonb_array_elements_text(${JSON.stringify(hashes)}::jsonb))
    `);
    const savedKeys = new Set(result.rows.map(({ workKey }) => workKey));
    const savedHashes = new Set(result.rows.map(({ hash }) => hash));
    return (work: ReaderWork & { workKey: string }) => savedKeys.has(work.workKey) || savedHashes.has(upstreamHash(work));
  }

  savedPage(userId: number, page: number, size = PAGE_SIZE) {
    return this.bookPage(
      userId,
      page,
      discoverSavedBooks,
      discoverySaved,
      sql`f.upstream_hash`,
      sql`f.saved_at`,
      sql`f.series_index, f.audible_id`,
      sql.empty(),
      size,
    );
  }

  async hiddenPage(userId: number, page: number) {
    // Legacy fork dismissals predate the upstream hash. Use the shared normalizer at read time.
    const legacy: { key: string; hash: string }[] = [];
    let after = '';
    for (;;) {
      const table = discoverDismissals;
      const rows = await this.db
        .select({ workKey: table.workKey, title: table.title, authors: table.authors })
        .from(table)
        .where(and(eq(table.userId, userId), isNull(table.upstreamHash), gt(table.workKey, after)))
        .orderBy(table.workKey)
        .limit(500);
      for (const row of rows) legacy.push({ key: row.workKey, hash: upstreamHash(row) });
      if (rows.length < 500) break;
      after = rows[rows.length - 1].workKey;
    }
    return this.bookPage(
      userId,
      page,
      discoverDismissals,
      discoveryDismissals,
      sql`coalesce(f.upstream_hash, legacy.hash, f.work_key)`,
      sql`f.created_at`,
      sql`null::text, null::text`,
      sql`left join jsonb_to_recordset(${JSON.stringify(legacy)}::jsonb) as legacy(key text, hash text) on legacy.key = f.work_key`,
    );
  }

  private async bookPage(
    userId: number,
    page: number,
    fork: typeof discoverSavedBooks | typeof discoverDismissals,
    upstream: typeof discoverySaved | typeof discoveryDismissals,
    hash: SQL,
    at: SQL,
    edition: SQL,
    join = sql.empty(),
    size = PAGE_SIZE,
  ): Promise<{ books: BookRow[]; page: number; pageCount: number }> {
    const {
      rows: [result],
    } = await this.db.execute<{ books: BookRow[]; page: number; pageCount: number }>(sql`
      with combined(hash, fork, "workKey", title, authors, "seriesName", "coverUrl", "seriesIndex", "audibleId", at) as (
        select ${hash}, true, f.work_key, f.title, f.authors, f.series_name, f.cover_url, ${edition}, ${at}
        from ${fork} f ${join} where f.user_id = ${userId}
        union all
        select work_hash, false, work_hash, work->>'title', coalesce(work->'authors', '[]'::jsonb),
          work->>'seriesName', work->>'coverUrl', work->>'seriesIndex',
          (select link->>'id' from jsonb_array_elements(work->'links') as link where link->>'source' = 'audible' limit 1), created_at
        from ${upstream} where user_id = ${userId} and nullif(work->>'title', '') is not null
      ), merged as (
        select distinct on (hash) "workKey", title, authors,
          coalesce("seriesName", max("seriesName") over work_group) as "seriesName",
          coalesce("seriesIndex", max("seriesIndex") over work_group) as "seriesIndex",
          coalesce("coverUrl", max("coverUrl") over work_group) as "coverUrl",
          coalesce("audibleId", max("audibleId") over work_group) as "audibleId",
          max(at) over work_group as newest
        from combined window work_group as (partition by hash)
        order by hash, fork desc, at desc, "workKey"
      ), counts as (
        select greatest(1, ceil(count(*)::numeric / ${size}))::int as "pageCount" from merged
      ), bounds as (
        select least(${page}::bigint, "pageCount")::int as page, "pageCount" from counts
      )
      select page, "pageCount", (
        select coalesce(jsonb_agg(to_jsonb(books) order by at desc, "workKey"), '[]'::jsonb)
        from (
          select "workKey", title, authors, "seriesName", "seriesIndex", "coverUrl", "audibleId", newest as at
          from merged order by newest desc, "workKey" limit ${size}
          offset ((select page::bigint from bounds) - 1) * ${size}
        ) books
      ) as books from bounds
    `);
    return result;
  }

  async savedCardIds(userId: number, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const table = discoverSavedLists;
    const rows = await this.db
      .select({ id: table.cardId })
      .from(table)
      .where(and(eq(table.userId, userId), inArray(table.cardId, ids)));
    return new Set(rows.map(({ id }) => id));
  }

  savedLists(userId: number, after?: { cardId: string; savedAtCursor: string }) {
    const table = discoverSavedLists;
    return this.db
      .select({
        cardId: table.cardId,
        snapshot: table.snapshot,
        savedAt: table.savedAt,
        savedAtCursor: sql<string>`${table.savedAt}::text`,
      })
      .from(table)
      .where(
        and(
          eq(table.userId, userId),
          after
            ? or(
                sql`${table.savedAt} < ${after.savedAtCursor}::timestamptz`,
                and(sql`${table.savedAt} = ${after.savedAtCursor}::timestamptz`, gt(table.cardId, after.cardId)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(table.savedAt), table.cardId)
      .limit(20);
  }

  async savedList(userId: number, cardId: string): Promise<SavedListSnapshot | undefined> {
    const table = discoverSavedLists;
    const [row] = await this.db
      .select({ snapshot: table.snapshot })
      .from(table)
      .where(and(eq(table.userId, userId), eq(table.cardId, cardId)));
    return row?.snapshot;
  }

  async saveList(userId: number, snapshot: SavedListSnapshot): Promise<void> {
    await this.db.insert(discoverSavedLists).values({ userId, cardId: snapshot.card.id, snapshot }).onConflictDoNothing();
  }

  async removeList(userId: number, cardId: string): Promise<void> {
    await this.db.delete(discoverSavedLists).where(and(eq(discoverSavedLists.userId, userId), eq(discoverSavedLists.cardId, cardId)));
  }
}
