import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import {
  appSettings,
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  bookMetadataFetchQueue,
  books,
  genres,
  readingProgress,
  readingSessions,
  userBookNotes,
  userBookRatings,
  userBookStatus,
} from '../../../db/schema';
import { DAY_MS } from '../discover.constants';
import type { ListBook } from '../lists/list-book';
import { SINGLE_CHAPTER } from '../pipeline/anchors';
import { sameWork, type WorkRef } from '../pipeline/work-identity';
import { GOODREADS_PAGES, GOODREADS_REVIEW_MARKER_PREFIX } from '../providers/goodreads-book-page';
import { discoverLists, discoverProviderCache } from '../schema/discover.schema';

export type WantedBook = {
  bookId: number;
  group: 2 | 3 | 4 | 5 | 6;
  title: string;
  authors: string[];
  seriesName: string | null;
  description: string | null;
  genres: string[];
  audibleId: string | null;
  goodreadsId: string | null;
  isbn13: string | null;
};

export type RedditWantedBook = { bookId: number; group: WantedBook['group']; title: string; author: string; seriesName: string | null };
export type RedditLibraryBook = Omit<RedditWantedBook, 'group'>;
/** `addedAt` is PostgreSQL's own text, as a JavaScript date drops the microseconds. */
export type LibraryPlace = { addedAt: string; bookId: number };
export type CriticWantedBook = Pick<WantedBook, 'bookId' | 'group' | 'title' | 'authors'>;
type ReviewOrder = 'history' | 'goodreads' | 'reddit' | 'critics';
type RankedBook = WantedBook & { lapsed: boolean };

const cache = discoverProviderCache;
const REVIEW_BACKFILL_KEY = 'reviews-backfill';
const REVIEW_BACKFILL_BATCH = 100;
const lastMetadata = { kind: 'feel', domain: 'goodreads-fill', key: 'metadata-page' } as const;
const bookAuthorsByOrder = sql`
  select ${authors.name} from ${bookAuthors}
  join ${authors} on ${authors.id} = ${bookAuthors.authorId}
  where ${bookAuthors.bookId} = ${books.id}
`;
const authorOrder = sql`order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId}`;
const nonBlankAuthor = sql`nullif(btrim(${authors.name}), '') is not null`;
// PostgreSQL spells the word boundary \y.
const chapterPattern = SINGLE_CHAPTER.source.replaceAll('\\b', '\\y');
const redditColumns = sql`
  ${books.id} as "bookId", ${bookMetadata.title} as title, ${bookMetadata.seriesName} as "seriesName",
  (${bookAuthorsByOrder} and ${nonBlankAuthor} ${authorOrder} limit 1) as author
`;
const criticColumns = sql`
  ${books.id} as "bookId", ${bookMetadata.title} as title,
  array(${bookAuthorsByOrder} and ${nonBlankAuthor} ${authorOrder} limit 1) as authors
`;
const columns = sql`
  ${books.id} as "bookId", ${bookMetadata.title} as title,
  array(${bookAuthorsByOrder} ${authorOrder}) as authors,
  array(select ${genres.name} from ${bookGenres}
    join ${genres} on ${genres.id} = ${bookGenres.genreId}
    where ${bookGenres.bookId} = ${books.id} order by ${genres.name}) as genres,
  left(${bookMetadata.description}, 6000) as description, ${bookMetadata.seriesName} as "seriesName",
  ${bookMetadata.audibleId} as "audibleId", ${bookMetadata.goodreadsId} as "goodreadsId", ${bookMetadata.isbn13} as isbn13
`;
const eligible = sql`${books.status} = 'present' and nullif(btrim(${bookMetadata.title}), '') is not null`;
const failedJoin = sql`
  left join ${cache} on ${cache.kind} = 'feel' and ${cache.domain} = 'goodreads-page-failed'
    and ${cache.key} = ${bookMetadata.goodreadsId}
`;
const lapsed = sql`${cache.key} is not null`;
const needsPage = (now: Date) => sql`
  ${bookMetadata.goodreadsId} ~ '^[0-9]{1,12}$'
  and (${cache.key} is null or (${cache.payload}::jsonb->>'until')::bigint <= ${now.getTime()})
  and not exists (
    select 1 from ${cache} as saved
    where saved.kind = 'feel' and saved.domain = 'goodreads-page' and saved.key = ${bookMetadata.goodreadsId}
  )
`;
const readingStarted = sql`
  greatest(
    (select max(${readingProgress.percentage}) from ${bookFiles}
      join ${readingProgress} on ${readingProgress.bookFileId} = ${bookFiles.id}
      where ${bookFiles.bookId} = ${userBookStatus.bookId} and ${readingProgress.userId} = ${userBookStatus.userId}),
    (select max(${audiobookProgress.percentage}) from ${audiobookProgress}
      where ${audiobookProgress.bookId} = ${userBookStatus.bookId} and ${audiobookProgress.userId} = ${userBookStatus.userId})
  ) >= 10
`;
const sessionActivity = (date: typeof readingSessions.startedAt | typeof readingSessions.endedAt) => sql`
  (select max(${date}) from ${readingSessions}
    where ${readingSessions.bookId} = ${userBookStatus.bookId}
      and ${readingSessions.userId} = ${userBookStatus.userId})
`;
const progressActivity = sql`
  (select max(${readingProgress.lastReadAt}) from ${bookFiles}
    join ${readingProgress} on ${readingProgress.bookFileId} = ${bookFiles.id}
    where ${bookFiles.bookId} = ${userBookStatus.bookId} and ${readingProgress.userId} = ${userBookStatus.userId}),
  (select ${audiobookProgress.capturedAt} from ${audiobookProgress}
    where ${audiobookProgress.bookId} = ${userBookStatus.bookId} and ${audiobookProgress.userId} = ${userBookStatus.userId})
`;
const finished = sql`coalesce(${userBookStatus.finishedAt}, ${userBookStatus.updatedAt})`;

const recentSince = (now: Date) => new Date(now.getTime() - 90 * DAY_MS).toISOString();

@Injectable()
export class ReviewWantedRepository {
  private metadataPageAt = 0;
  private metadataPageMonotonicAt?: number;

  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  history(limit: number, offset: number, now: Date): Promise<WantedBook[]> {
    return this.ranked(limit, offset, now, 'history');
  }

  /** With `since`, only books added, rated, noted, read or finished after it. */
  redditPage(limit: number, offset: number, now: Date, since?: Date): Promise<RedditWantedBook[]> {
    return this.ranked(Math.min(200, limit), offset, now, 'reddit', undefined, since);
  }

  /**
   * Every book added more than 90 days ago, newest first: those the ranking leaves out, and some it holds.
   * Going on from a place, not an offset, costs no more at the end of a large library.
   */
  async redditLibraryPage(
    limit: number,
    now: Date,
    after: LibraryPlace = { addedAt: recentSince(now), bookId: 0 },
  ): Promise<{ books: RedditLibraryBook[]; next?: LibraryPlace }> {
    const size = Math.min(200, limit);
    const date = sql`${after.addedAt}::timestamptz`;
    const { rows } = await this.db.execute<RedditLibraryBook & { addedAt: string; eligible: boolean }>(sql`
      with page as materialized (
        select ${books.id}, ${books.addedAt} from ${books}
        where ${books.status} = 'present'
          and (${books.addedAt} < ${date} or (${books.addedAt} = ${date} and ${books.id} > ${after.bookId}))
        order by ${books.addedAt} desc, ${books.id} limit ${size}
      )
      select ${redditColumns}, page.added_at::text as "addedAt",
        coalesce(${eligible} and ${bookMetadata.title} !~* ${chapterPattern}, false) as eligible
      from page join ${books} on ${books.id} = page.id
      left join ${bookMetadata} on ${bookMetadata.bookId} = page.id
      order by page.added_at desc, page.id
    `);
    const last = rows.at(-1);
    return {
      books: rows
        .filter(({ author, eligible }) => author && eligible)
        .map(({ bookId, title, author, seriesName }) => ({ bookId, title, author, seriesName })),
      ...(last && rows.length >= size && { next: { addedAt: last.addedAt, bookId: last.bookId } }),
    };
  }

  /** The first books in line that are not in `seen`: a place by offset would shift as books are added, rated or removed. */
  criticPage(limit: number, seen: ReadonlySet<number>, now: Date): Promise<CriticWantedBook[]> {
    return this.ranked(Math.min(200, limit), 0, now, 'critics', seen);
  }

  async goodreadsNext(limit: number, now: Date): Promise<WantedBook[]> {
    const ranked = await this.ranked(limit, 0, now, 'goodreads');
    const untried = ranked.filter(({ lapsed }) => !lapsed);
    if (untried.length >= limit) return untried;
    const excluded = ranked.map(({ bookId }) => sql`${bookId}`);
    const { rows } = await this.db.execute<RankedBook>(sql`
      select ${columns}, 6 as "group", ${lapsed} as lapsed
      from ${books} join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      ${failedJoin}
      where ${eligible} and ${needsPage(now)}
        ${excluded.length ? sql`and ${books.id} not in (${sql.join(excluded, sql`, `)})` : sql.empty()}
      order by lapsed, ${books.addedAt} desc, ${books.id}
      limit ${limit - untried.length}
    `);
    return [...ranked, ...rows].sort((a, b) => Number(a.lapsed) - Number(b.lapsed)).slice(0, limit);
  }

  private ranked(limit: number, offset: number, now: Date, order: 'reddit', seen?: undefined, since?: Date): Promise<RedditWantedBook[]>;
  private ranked(limit: number, offset: number, now: Date, order: 'history' | 'goodreads'): Promise<RankedBook[]>;
  private ranked(limit: number, offset: number, now: Date, order: 'critics', seen: ReadonlySet<number>): Promise<CriticWantedBook[]>;
  private async ranked(
    limit: number,
    offset: number,
    now: Date,
    order: ReviewOrder,
    seen?: ReadonlySet<number>,
    since?: Date,
  ): Promise<(RankedBook | RedditWantedBook | CriticWantedBook)[]> {
    if (limit <= 0) return [];
    const goodreads = order === 'goodreads';
    const reddit = order === 'reddit';
    const critics = order === 'critics';
    const turnsByReader = reddit || critics;
    const cutoff = recentSince(now);
    const { rows } = await this.db.execute<RankedBook | RedditWantedBook | CriticWantedBook>(sql`
      with rated_or_noted as (
        select ${userBookRatings.bookId} as book_id, ${userBookRatings.userId} as user_id, ${userBookRatings.updatedAt} as activity
        from ${userBookRatings} where ${userBookRatings.rating} is not null
        union all
        select ${userBookNotes.bookId}, ${userBookNotes.userId}, ${userBookNotes.updatedAt}
        from ${userBookNotes} where ${turnsByReader ? sql`btrim(${userBookNotes.note})` : sql`${userBookNotes.note}`} <> ''
      ), reading as (
        select ${userBookStatus.bookId} as book_id, ${userBookStatus.userId} as user_id,
          ${turnsByReader ? sql`false` : sql`coalesce(${readingStarted}, false)`} as started,
          greatest(
            ${sessionActivity(turnsByReader ? readingSessions.endedAt : readingSessions.startedAt)},
            ${turnsByReader ? sql`${progressActivity},` : sql.empty()}
            ${userBookStatus.updatedAt}
          ) as activity
        from ${userBookStatus} where ${userBookStatus.status} in ('reading', 'rereading')
      ), evidence as (
        select book_id, user_id, ${reddit ? sql`case when activity > ${cutoff}::timestamptz then 2 else 6 end` : sql`2`} as priority,
          started, activity from reading
        union all
        select book_id, user_id, 3, false, max(activity) from rated_or_noted group by book_id, user_id
        union all
        select ${books.id}, ${turnsByReader ? sql`-${books.libraryId}` : sql`0`}, ${critics ? sql`5` : sql`4`}, false, ${books.addedAt}
        from ${books}
        where ${books.addedAt} > ${cutoff}::timestamptz
        union all
        select ${userBookStatus.bookId}, ${userBookStatus.userId}, ${critics ? sql`4` : sql`5`}, false, ${finished}
        from ${userBookStatus} where ${userBookStatus.status} = 'read' and ${finished} > ${cutoff}::timestamptz${
          critics
            ? sql`
        union all select ${books.id}, 0, 6, false, ${books.addedAt} from ${books}`
            : sql.empty()
        }
      ), turns as (
        select evidence.*, ${goodreads ? lapsed : sql`false`} as lapsed,
          row_number() over (partition by priority, user_id order by started desc, activity desc, evidence.book_id) as turn
        from ${
          turnsByReader
            ? sql`(
          select *, min(priority) over (partition by book_id) as best_priority from evidence
        ) as evidence`
            : sql`evidence`
        }
        join ${books} on ${books.id} = evidence.book_id
        join ${bookMetadata} on ${bookMetadata.bookId} = evidence.book_id
        ${goodreads ? failedJoin : sql.empty()}
        where ${eligible} ${goodreads ? sql`and ${needsPage(now)}` : sql.empty()}
        ${
          turnsByReader
            ? sql`and priority = best_priority and ${bookMetadata.title} !~* ${chapterPattern}
          and exists (${bookAuthorsByOrder} and ${nonBlankAuthor})`
            : sql.empty()
        }
        ${since ? sql`and evidence.activity > ${since.toISOString()}::timestamptz` : sql.empty()}
      ), first_turn as (
        select distinct on (book_id) book_id, priority, turn, user_id, lapsed from turns
        order by book_id, priority, turn, user_id
      ), selected as (
        select * from first_turn${
          seen
            ? sql` where not exists (select 1 from unnest(${`{${[...seen].join(',')}}`}::int[]) as seen(id) where seen.id = first_turn.book_id)`
            : sql.empty()
        } order by lapsed, priority, turn, user_id, book_id limit ${limit} offset ${offset}
      )
      select ${reddit ? redditColumns : critics ? criticColumns : columns}, selected.priority as "group"${reddit ? sql.empty() : sql`, selected.lapsed`}
      from selected
      join ${books} on ${books.id} = selected.book_id
      join ${bookMetadata} on ${bookMetadata.bookId} = selected.book_id
      order by lapsed, priority, turn, user_id, selected.book_id
    `);
    return rows;
  }

  async listId(work: WorkRef): Promise<string | null> {
    const table = discoverLists;
    const { rows } = await this.db.execute<{ books: ListBook[] }>(sql`
      select ${table.books} from ${table}
      where ${table.source} in ('goodreads_choice', 'goodreads_shelf', 'book_clubs') and ${table.refreshedAt} is not null
      order by ${table.listId}
    `);
    for (const row of rows) {
      const found = row.books.find((book) => /^\d{1,12}$/.test(book.goodreadsBookId ?? '') && sameWork(work, book));
      if (found?.goodreadsBookId) return found.goodreadsBookId;
    }
    return null;
  }

  async booksWithReviews(): Promise<number> {
    await this.backfillReviewMarkers();
    // Keep the payload filter outside the indexed lookup so it only reads marker rows.
    const { rows } = await this.db.execute<{ count: number }>(sql`
      select count(*)::integer as count from ${bookMetadata}
      join ${books} on ${books.id} = ${bookMetadata.bookId} and ${books.status} = 'present'
      join lateral (
        select payload from ${cache}
        where kind = 'feel' and domain = ${GOODREADS_PAGES}
          and key = ${GOODREADS_REVIEW_MARKER_PREFIX} || ${bookMetadata.goodreadsId}
        offset 0
      ) as marker on marker.payload = 'true'
    `);
    return rows[0].count;
  }

  private async backfillReviewMarkers(): Promise<void> {
    // The cursor and markers advance in one statement. A concurrent page save owns its marker.
    await this.db.execute(sql`
      with cursor as (
        select coalesce((
          select payload from ${cache}
          where kind = 'feel' and domain = ${GOODREADS_PAGES} and key = ${REVIEW_BACKFILL_KEY}
        ), '""')::jsonb #>> '{}' as after_key
      ), batch as materialized (
        select key from ${cache}
        where kind = 'feel' and domain = ${GOODREADS_PAGES} and key > (select after_key from cursor)
          and key <= '999999999999' and key ~ '^[0-9]{1,12}$'
        order by key limit ${REVIEW_BACKFILL_BATCH}
      ), markers as (
        insert into ${cache} (kind, domain, key, payload, fetched_at)
        select 'feel', ${GOODREADS_PAGES}, ${GOODREADS_REVIEW_MARKER_PREFIX} || batch.key,
          (case when jsonb_typeof(page.payload::jsonb->'reviews') = 'array'
            then jsonb_array_length(page.payload::jsonb->'reviews') > 0 else false end)::text,
          page.fetched_at
        from batch join ${cache} as page on page.kind = 'feel' and page.domain = ${GOODREADS_PAGES} and page.key = batch.key
        where not exists (
          select 1 from ${cache} as marker where marker.kind = 'feel' and marker.domain = ${GOODREADS_PAGES}
            and marker.key = ${GOODREADS_REVIEW_MARKER_PREFIX} || batch.key
        )
        order by batch.key
        on conflict (kind, domain, key) do nothing
      )
      insert into ${cache} as progress (kind, domain, key, payload, fetched_at)
      select 'feel', ${GOODREADS_PAGES}, ${REVIEW_BACKFILL_KEY},
        case when count(*) < ${REVIEW_BACKFILL_BATCH} then 'null' else to_json(max(key))::text end, now()
      from batch having (select after_key from cursor) is not null
      on conflict (kind, domain, key) do update set payload = excluded.payload, fetched_at = excluded.fetched_at
      where progress.payload <> 'null' and (
        excluded.payload = 'null' or (progress.payload::jsonb #>> '{}') < (excluded.payload::jsonb #>> '{}')
      )
    `);
  }

  async metadataBusy(): Promise<boolean> {
    const queue = bookMetadataFetchQueue;
    const { rows } = await this.db.execute<{ busy: boolean }>(sql`
      select exists (
        select 1 from ${queue} where ${queue.status} = 'processing'
      ) or (
        not exists (
          select 1 from ${appSettings} where ${appSettings.key} = 'book_metadata_fetch_paused' and ${appSettings.value} = 'true'
        ) and exists (
          select 1 from ${queue} where ${queue.status} = 'queued'
        )
      ) as busy
    `);
    return rows[0].busy;
  }

  async recordMetadataPage(at: number): Promise<void> {
    this.metadataPageAt = Math.max(this.metadataPageAt, at);
    this.metadataPageMonotonicAt = performance.now();
    const fetchedAt = new Date(at);
    await this.db
      .insert(cache)
      .values({ ...lastMetadata, payload: JSON.stringify(at), fetchedAt })
      .onConflictDoUpdate({
        target: [cache.kind, cache.domain, cache.key],
        set: { payload: sql`excluded.payload`, fetchedAt },
        where: sql`${cache.fetchedAt} < ${fetchedAt.toISOString()}::timestamptz`,
      });
  }

  async lastMetadataPage(): Promise<{ at: number; monotonicAt?: number }> {
    const { rows } = await this.db.execute<{ at: number }>(sql`
      select ${cache.payload}::bigint::double precision as at from ${cache}
      where ${cache.kind} = ${lastMetadata.kind} and ${cache.domain} = ${lastMetadata.domain} and ${cache.key} = ${lastMetadata.key}
    `);
    return { at: Math.max(this.metadataPageAt, rows[0]?.at ?? 0), monotonicAt: this.metadataPageMonotonicAt };
  }
}
