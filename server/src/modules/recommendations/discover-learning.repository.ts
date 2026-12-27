import { discoverDay } from './discover-day';
import { Inject, Injectable } from '@nestjs/common';
import type { DiscoverLearned, DiscoverRateBook } from '@bookorbit/types';
import { and, desc, type SQLWrapper, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { RequestUser } from '../../common/types/request-user';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import type * as schema from '../../db/schema';
import { authors, bookAuthors, bookMetadata, bookRequests, books, readingAttempts, userBookRatings, userBookStatus } from '../../db/schema';
import { LibraryService } from '../library/library.service';
import {
  DAY_MS,
  EXPOSURE_RECOVERY_DAYS,
  EXPOSURE_ROTATION_FLOOR,
  EXPOSURE_ROTATION_HEAD,
  RATE_NEXT_DAYS,
  RATE_NEXT_LIMIT,
  REQUEST_SEED_DAYS,
  REQUEST_SEED_LIMIT,
} from './discover.constants';
import { discoverDismissals, discoverExposures } from './schema/discover.schema';
import { workKey } from './pipeline/work-identity';
import type { SeedWork } from './pipeline/pick-scoring';
import type { DiscoverSection } from '@bookorbit/types';

export type LearnedEvent = DiscoverLearned & SeedWork & { bookId?: number };
type Exposure = typeof discoverExposures.$inferSelect;

function rateTitleKey(id: SQLWrapper) {
  return sql<string | null>`(
    select 't' || md5(lower(normalize(bm.title, NFKC)) || chr(31) || lower(normalize(a.name, NFKC)))
    from book_metadata bm
    join book_authors ba on ba.book_id = bm.book_id
    join authors a on a.id = ba.author_id
    where bm.book_id = ${id}
    order by ba.display_order, ba.author_id limit 1
  )`;
}

@Injectable()
export class DiscoverLearningRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly libraries: LibraryService,
  ) {}

  async recordServed(userId: number, sections: DiscoverSection[], now: Date, showHead = true): Promise<void> {
    const offered = new Set<string>();
    const shown = new Set<string>();
    for (const { kind, items } of sections) {
      for (const [index, item] of items.entries()) {
        offered.add(item.workKey);
        if (showHead && kind !== 'award' && kind !== 'list' && index < EXPOSURE_ROTATION_HEAD) shown.add(item.workKey);
      }
    }
    if (!offered.size) return;

    const t = discoverExposures;
    const today = discoverDay(now);
    const counts = sql`excluded.shown_days = 1 and (${t.lastShownOn} is null or ${t.lastShownOn} < excluded.last_shown_on)
      and ${t.requestedAt} is null`;
    await this.db
      .insert(t)
      .values(
        // Sorted so two requests for one reader lock the same rows in the same order and cannot deadlock.
        [...offered].sort().map((key) => ({
          userId,
          workKey: key,
          shownDays: shown.has(key) ? 1 : 0,
          lastShownOn: shown.has(key) ? today : null,
          firstOfferedAt: now,
          lastOfferedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [t.userId, t.workKey],
        set: {
          firstOfferedAt: sql`coalesce(${t.firstOfferedAt}, excluded.first_offered_at)`,
          lastOfferedAt: sql`greatest(${t.lastOfferedAt}, excluded.last_offered_at)`,
          shownDays: sql`case when ${counts} then ${t.shownDays} + 1 else ${t.shownDays} end`,
          lastShownOn: sql`case when ${counts} then excluded.last_shown_on else ${t.lastShownOn} end`,
        },
      });
  }

  async exposures(userId: number, now: Date, keys: string[]): Promise<(key: string, strength: number) => number> {
    if (!keys.length) return () => 1;
    const t = discoverExposures;
    const rows = await this.db
      .select({ workKey: t.workKey, lastShownOn: t.lastShownOn })
      .from(t)
      .where(and(eq(t.userId, userId), inArray(t.workKey, keys), isNull(t.requestedAt), isNotNull(t.lastShownOn)));
    const shown = new Map(rows.map((row) => [row.workKey, row.lastShownOn]));
    return (key, strength) => {
      const lastShownOn = shown.get(key);
      return lastShownOn ? exposurePenalty(lastShownOn, now, strength) : 1;
    };
  }

  async requests(userId: number, now: Date): Promise<{ work: SeedWork & { seriesName: string | null }; at: Date }[]> {
    const t = bookRequests;
    const cutoff = new Date(now.getTime() - REQUEST_SEED_DAYS * DAY_MS);
    const rows = await this.db
      .select({
        title: t.title,
        authors: t.authors,
        seriesName: t.seriesName,
        providerKey: t.providerKey,
        providerId: t.providerId,
        createdAt: t.createdAt,
      })
      .from(t)
      .where(and(eq(t.userId, userId), gte(t.createdAt, cutoff), lte(t.createdAt, now), sql`${t.status} not in ('rejected', 'cancelled', 'failed')`))
      .orderBy(desc(t.createdAt), desc(t.id))
      .limit(1000);
    const keys = [...new Set(rows.map(workKey))];
    if (!keys.length) return [];
    const e = discoverExposures;
    const offers = new Map(
      (
        await this.db
          .select({ workKey: e.workKey, at: e.firstOfferedAt })
          .from(e)
          .where(and(eq(e.userId, userId), inArray(e.workKey, keys)))
      ).map(({ workKey: key, at }) => [key, at]),
    );
    const found = new Set<string>();
    const requests = rows.flatMap((row) => {
      const key = workKey(row);
      const at = offers.get(key);
      if (!at || at > row.createdAt || found.has(key)) return [];
      found.add(key);
      const { title, authors, seriesName, providerKey, providerId } = row;
      return [{ work: { title, authors, seriesName, audibleId: providerKey === 'audible' ? providerId : null }, at: row.createdAt }];
    });
    if (found.size)
      await this.db
        .update(e)
        .set({ shownDays: 0, restUntil: null, requestedAt: now })
        .where(and(eq(e.userId, userId), isNull(e.requestedAt), inArray(e.workKey, [...found])));
    return requests.slice(0, REQUEST_SEED_LIMIT);
  }

  /**
   * Whether the reader rated a book, or finished, abandoned or started one, since the given time: what the taste pool
   * reads, so the picks are due again. Progress alone is not a change of opinion.
   */
  async opinionsChangedSince(userId: number, since: Date): Promise<boolean> {
    const at = sql`${since.toISOString()}::timestamptz`;
    // Reading progress rewrites the auto-projected status row on every sync, so only a status the reader set counts.
    const { rows } = await this.db.execute<{ changed: boolean }>(sql`
      select (
        exists (
          select 1 from ${userBookRatings}
          where ${eq(userBookRatings.userId, userId)} and ${userBookRatings.updatedAt} > ${at}
        ) or exists (
          select 1 from ${readingAttempts}
          where ${eq(readingAttempts.userId, userId)}
            and (${readingAttempts.createdAt} > ${at} or ${readingAttempts.updatedAt} > ${at})
        ) or exists (
          select 1 from ${userBookStatus}
          where ${eq(userBookStatus.userId, userId)} and ${eq(userBookStatus.source, 'manual')}
            and ${userBookStatus.updatedAt} > ${at}
        )
      ) as changed
    `);
    return rows[0].changed;
  }

  async dismissals(userId: number): Promise<(LearnedEvent & { at: Date })[]> {
    const t = discoverDismissals;
    const rows = await this.db
      .select({ title: t.title, authors: t.authors, at: t.createdAt })
      .from(t)
      .where(eq(t.userId, userId))
      .orderBy(desc(t.createdAt))
      .limit(20);
    return rows.map((row) => ({ ...row, kind: 'dismissed', audibleId: null }));
  }

  async visibleBookIds(user: RequestUser, ids: number[]): Promise<Set<number>> {
    if (!ids.length) return new Set();
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    if (!libraryIds.length) return new Set();
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(
        and(
          inArray(books.id, ids),
          inArray(books.libraryId, libraryIds),
          eq(books.status, 'present'),
          ...buildContentFilterClauses(user.contentFilters, this.db),
        ),
      );
    return new Set(rows.map(({ id }) => id));
  }

  async rateNext(user: RequestUser, now: Date): Promise<DiscoverRateBook[]> {
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    if (!libraryIds.length) return [];
    const t = userBookStatus;
    const r = userBookRatings;
    const e = discoverExposures;
    const cutoff = new Date(now.getTime() - RATE_NEXT_DAYS * DAY_MS);
    const { rows } = await this.db.execute<{ bookId: number; title: string; authors: string[] }>(sql`
      with finished as (
        select ${books.id} as id, ${bookMetadata.title} as title, ${t.finishedAt} as finished,
          ${workKeySql(books.id)} as linked_key, ${rateTitleKey(books.id)} as title_key
        from ${t}
        join ${books} on ${books.id} = ${t.bookId}
        join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        where ${and(
          eq(t.userId, user.id),
          gte(t.finishedAt, cutoff),
          lte(t.finishedAt, now),
          inArray(t.status, ['read', 'rereading']),
          inArray(books.libraryId, libraryIds),
          eq(books.status, 'present'),
          isNotNull(bookMetadata.title),
          ...buildContentFilterClauses(user.contentFilters, this.db),
        )}
      ), rated as materialized (
        select ${workKeySql(r.bookId)} as linked_key, ${rateTitleKey(r.bookId)} as title_key
        from ${r} where ${r.userId} = ${user.id} and ${r.rating} is not null
      ), by_link as (
        select distinct on (linked_key) * from finished f
        where f.linked_key not in (select linked_key from rated)
          and f.title_key not in (select title_key from rated where title_key is not null)
          and not exists (select 1 from ${e} where ${e.userId} = ${user.id} and ${e.skipped}
            and ${e.workKey} in ('rate:' || f.linked_key, 'rate:' || f.title_key))
        order by linked_key, finished desc, id desc
      ), latest as (
        select distinct on (coalesce(title_key, linked_key)) * from by_link
        order by coalesce(title_key, linked_key), finished desc, id desc
      )
      select id as "bookId", title, array(
        select ${authors.name} from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId}
        where ${bookAuthors.bookId} = latest.id order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId}
      ) as authors from latest order by finished desc, id desc limit ${RATE_NEXT_LIMIT}
    `);
    return rows;
  }

  async knownWorks(userId: number, ids: number[], titles: string[]) {
    const t = userBookStatus;
    const r = userBookRatings;
    const keys = [...new Set(titles.map((title) => title.toLowerCase()))];
    const { rows } = await this.db.execute<{ id: number | null; finished: boolean; title: string | null; authors: string[] }>(sql`
      with known as materialized (
        select ${t.bookId} as id, ${t.status} in ('read', 'rereading') as finished
        from ${t} where ${t.userId} = ${userId} and ${t.status} not in ('unread', 'want_to_read')
        union
        select ${r.bookId} as id, false as finished from ${r} where ${r.userId} = ${userId} and ${r.rating} is not null
      ), groups as (
        select ${workKeySql(sql`known.id`)} as key, bool_or(known.finished) as finished from known group by 1
      )
      select ${books.id} as id, groups.finished, null as title, array[]::text[] as authors from ${books}
      join groups on groups.key = ${workKeySql(books.id)}
      where ${inArray(books.id, ids)}
      union all
      select null as id, known.finished, lower(${bookMetadata.title}) as title, array(
        select ${authors.name} from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId}
        where ${bookAuthors.bookId} = known.id
      ) as authors
      from known join ${bookMetadata} on ${bookMetadata.bookId} = known.id
      where ${inArray(sql`lower(${bookMetadata.title})`, keys)}
    `);
    // finished: the reader finished it (read or rereading); other known books were started, given up or only rated.
    const result = { ids: new Map<number, boolean>(), titles: new Map<string, { title: string; authors: string[]; finished: boolean }[]>() };
    for (const { id, finished, title, authors } of rows) {
      if (id !== null) result.ids.set(id, (result.ids.get(id) ?? false) || finished);
      if (title === null) continue;
      const works = result.titles.get(title) ?? [];
      works.push({ title, authors, finished });
      result.titles.set(title, works);
    }
    return result;
  }

  async skipRate(user: RequestUser, bookId: number): Promise<void> {
    if (!(await this.visibleBookIds(user, [bookId])).has(bookId)) return;
    const [book] = await this.db
      // The book id goes in as a value: a one-table select renders books.id as a bare "id", which the title subquery binds to authors.id.
      .select({ key: workKeySql(sql`${bookId}::int`), titleKey: rateTitleKey(sql`${bookId}::int`) })
      .from(books)
      .where(eq(books.id, bookId));
    if (!book?.key) return;
    const t = discoverExposures;
    const keys = [book.key, book.titleKey].filter((key): key is string => key !== null);
    await this.db
      .insert(t)
      .values(keys.map((key) => ({ userId: user.id, workKey: `rate:${key}`, skipped: true })))
      .onConflictDoUpdate({ target: [t.userId, t.workKey], set: { skipped: true } });
  }

  async clearExposure(userId: number, key: string): Promise<void> {
    const t = discoverExposures;
    await this.db
      .update(t)
      .set({ lastShownOn: null, shownDays: 0 })
      .where(and(eq(t.userId, userId), eq(t.workKey, key)));
  }
}

function exposurePenalty(lastShownOn: NonNullable<Exposure['lastShownOn']>, now: Date, strength: number): number {
  const today = Date.parse(discoverDay(now));
  const days = Math.max(0, (today - Date.parse(lastShownOn)) / DAY_MS);
  // Shown in the top spots today: it keeps its place, so the head changes once a day and not on every reload.
  if (days === 0) return 1;
  const recovered = Math.min(1, (days * (0.5 + strength)) / EXPOSURE_RECOVERY_DAYS);
  return EXPOSURE_ROTATION_FLOOR + (1 - EXPOSURE_ROTATION_FLOOR) * recovered;
}
