import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { openableBooks } from '../../common/book-clues/book-clues';
import { parsePgTimestamptz } from '../../common/utils/pg-timestamp.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import {
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookLinks,
  bookMetadata,
  books,
  genres,
  readingAttempts,
  readingProgress,
  readingSessions,
  userBookRatings,
  userBookStatus,
} from '../../db/schema';
import type * as schema from '../../db/schema';
import { authorSeeds } from '../discover/discover-ranking';
import type { ReadingRow } from './pipeline/seed-selection';
import { discoverUserState } from './schema/discover.schema';

const DATES = ['startedAt', 'finishedAt', 'statusChangedAt', 'ratedAt', 'firstSessionAt', 'lastSessionAt'] as const;
type DateField = (typeof DATES)[number];

type ReadingProjection = Omit<ReadingRow, 'status' | 'title' | DateField> & {
  status: (typeof userBookStatus.$inferSelect)['status'] | null;
  title: (typeof bookMetadata.$inferSelect)['title'];
} & Record<DateField, string | null>;

export function mapReadingRow(row: ReadingProjection): ReadingRow {
  const dates = Object.fromEntries(DATES.map((field) => [field, row[field] === null ? null : parsePgTimestamptz(row[field])]));
  return { ...row, title: row.title ?? '', status: row.status ?? 'unread', ...(dates as Record<DateField, Date | null>) };
}

@Injectable()
export class DiscoverReadingRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async hasRecentActivity(userId: number, since: Date): Promise<boolean> {
    const cutoff = since.toISOString();
    const { rows } = await this.db.execute<{ active: boolean }>(sql`
      select exists (
        select 1 from ${discoverUserState}
        where ${discoverUserState.userId} = ${userId} and ${discoverUserState.lastViewedAt} >= ${cutoff}::timestamptz
      ) or exists (
        select 1 from ${readingSessions}
        where ${readingSessions.userId} = ${userId} and ${readingSessions.startedAt} >= ${cutoff}::timestamptz
      ) as active
    `);
    return rows[0].active;
  }

  async releaseSeeds(userId: number, libraryIds: number[]) {
    if (!libraryIds.length) return [];
    const stars = sql`coalesce(${userBookRatings.ratingExact}, ${userBookRatings.rating})`;
    const author = sql<string | null>`(
      select ${authors.name} from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
      where ${bookAuthors.bookId} = ${books.id} order by ${bookAuthors.displayOrder}, ${authors.id} limit 1
    )`;
    const recent = (favorite: boolean) =>
      this.db
        .select({
          bookId: books.id,
          libraryId: books.libraryId,
          title: sql<string>`${bookMetadata.title}`,
          author,
          asin: bookMetadata.audibleId,
          goodreadsId: bookMetadata.goodreadsId,
          series: bookMetadata.seriesName,
          language: bookMetadata.language,
          groupId: bookLinks.groupId,
        })
        .from(books)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(bookLinks, eq(bookLinks.bookId, books.id))
        .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, userId)))
        .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
        .where(
          and(
            openableBooks(this.db, { libraryIds }),
            eq(books.status, 'present'),
            isNotNull(bookMetadata.title),
            sql`${userBookStatus.status} is distinct from 'abandoned'`,
            favorite
              ? sql`${stars} >= 4`
              : and(eq(userBookStatus.status, 'read'), isNotNull(userBookStatus.finishedAt), sql`(${stars} is null or ${stars} >= 3)`),
          ),
        )
        .orderBy(desc(favorite ? userBookRatings.updatedAt : userBookStatus.finishedAt), books.id)
        .limit(48);
    const [favorites, finished] = await Promise.all([recent(true), recent(false)]);
    return authorSeeds(favorites, finished);
  }

  async readingRows(userId: number): Promise<ReadingRow[]> {
    const { rows } = await this.db.execute<ReadingProjection>(sql`
      with reading_books as (
        select ${userBookStatus.bookId} from ${userBookStatus} where ${userBookStatus.userId} = ${userId}
        union
        select ${userBookRatings.bookId} from ${userBookRatings} where ${userBookRatings.userId} = ${userId}
      ), sessions as (
        select ${readingSessions.bookId}, min(${readingSessions.startedAt}) as first_at, max(${readingSessions.startedAt}) as last_at,
          sum(${readingSessions.durationSeconds}) as total_seconds
        from ${readingSessions}
        where ${readingSessions.userId} = ${userId}
        group by ${readingSessions.bookId}
      ), reads as (
        select ${readingAttempts.bookId}, count(*) as completed
        from ${readingAttempts}
        where ${readingAttempts.userId} = ${userId}
          and ${readingAttempts.outcome} = 'completed'
          and ${readingAttempts.deletedAt} is null
          and ${readingAttempts.bookId} is not null
        group by ${readingAttempts.bookId}
      ), progress as (
        select ${bookFiles.bookId} as book_id, max(${readingProgress.percentage}) as percentage
        from ${readingProgress}
        inner join ${bookFiles} on ${bookFiles.id} = ${readingProgress.bookFileId}
        where ${readingProgress.userId} = ${userId}
        group by ${bookFiles.bookId}
        union all
        select ${audiobookProgress.bookId}, max(${audiobookProgress.percentage})
        from ${audiobookProgress}
        where ${audiobookProgress.userId} = ${userId}
        group by ${audiobookProgress.bookId}
      ), furthest as (
        -- The furthest of a book's formats, so listening past a tenth counts however far the ebook is.
        select book_id, max(percentage) as percentage from progress group by book_id
      )
      select ${books.id} as "bookId",
        ${workKeySql(books.id)} as "groupKey",
        ${bookMetadata.title} as "title",
        array(
          select ${authors.name}
          from ${bookAuthors}
          inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
          where ${bookAuthors.bookId} = ${books.id}
          order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId}
        ) as "authors",
        left(${bookMetadata.description}, 12000) as "description",
        array(
          select ${genres.name}
          from ${bookGenres}
          inner join ${genres} on ${genres.id} = ${bookGenres.genreId}
          where ${bookGenres.bookId} = ${books.id}
          order by ${genres.name}
        ) as "genres",
        ${bookMetadata.seriesName} as "seriesName",
        ${bookMetadata.seriesIndex} as "seriesIndex",
        ${bookMetadata.audibleId} as "audibleId",
        ${bookMetadata.goodreadsId} as "goodreadsId",
        ${userBookStatus.status} as "status",
        -- The exact rating keeps half stars; the whole one is a rounded copy.
        coalesce(${userBookRatings.ratingExact}, ${userBookRatings.rating}) as "rating",
        ${userBookStatus.startedAt}::text as "startedAt",
        ${userBookStatus.finishedAt}::text as "finishedAt",
        ${userBookStatus.updatedAt}::text as "statusChangedAt",
        case when ${userBookRatings.rating} is not null then ${userBookRatings.updatedAt}::text end as "ratedAt",
        sessions.first_at::text as "firstSessionAt",
        sessions.last_at::text as "lastSessionAt",
        furthest.percentage as "progress",
        ${userBookRatings.cawpileE} as "enjoyment",
        coalesce(reads.completed, 0)::int as "completedReads",
        sessions.total_seconds::float8 as "readSeconds",
        case when ${userBookRatings.cawpileC} is not null then json_build_object(
          'c', ${userBookRatings.cawpileC},
          'a', ${userBookRatings.cawpileA},
          'w', ${userBookRatings.cawpileW},
          'p', ${userBookRatings.cawpileP},
          'i', ${userBookRatings.cawpileI},
          'l', ${userBookRatings.cawpileL}
        ) end as "cawpile",
        ${userBookRatings.cawpileVariant} as "cawpileVariant"
      from reading_books
      inner join ${books} on ${books.id} = reading_books.book_id
      left join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      left join ${userBookStatus} on ${userBookStatus.bookId} = ${books.id} and ${userBookStatus.userId} = ${userId}
      left join ${userBookRatings} on ${userBookRatings.bookId} = ${books.id} and ${userBookRatings.userId} = ${userId}
      left join sessions on sessions.book_id = ${books.id}
      left join reads on reads.book_id = ${books.id}
      left join furthest on furthest.book_id = ${books.id}
      order by ${books.id}
    `);
    return rows.map(mapReadingRow);
  }
}
