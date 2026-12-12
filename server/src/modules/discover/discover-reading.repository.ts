import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { parsePgTimestamptz } from '../../common/utils/pg-timestamp.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import { authors, bookAuthors, bookMetadata, books, readingSessions, userBookRatings, userBookStatus } from '../../db/schema';
import type * as schema from '../../db/schema';
import type { ReadingRow } from './pipeline/seed-selection';
import { discoverUserState } from './schema/discover.schema';

type ReadingProjection = Omit<ReadingRow, 'status' | 'finishedAt' | 'title'> & {
  status: (typeof userBookStatus.$inferSelect)['status'] | null;
  finishedAt: string | null;
  title: (typeof bookMetadata.$inferSelect)['title'];
};

export function mapReadingRow(row: ReadingProjection): ReadingRow {
  return {
    ...row,
    title: row.title ?? '',
    status: row.status ?? 'unread',
    finishedAt: row.finishedAt === null ? null : parsePgTimestamptz(row.finishedAt),
  };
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

  async readingRows(userId: number): Promise<ReadingRow[]> {
    const { rows } = await this.db.execute<ReadingProjection>(sql`
      with reading_books as (
        select ${userBookStatus.bookId} from ${userBookStatus} where ${userBookStatus.userId} = ${userId}
        union
        select ${userBookRatings.bookId} from ${userBookRatings} where ${userBookRatings.userId} = ${userId}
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
        ${bookMetadata.seriesName} as "seriesName",
        ${bookMetadata.seriesIndex} as "seriesIndex",
        ${bookMetadata.audibleId} as "audibleId",
        ${userBookStatus.status} as "status",
        ${userBookRatings.rating} as "rating",
        ${userBookStatus.finishedAt}::text as "finishedAt"
      from reading_books
      inner join ${books} on ${books.id} = reading_books.book_id
      left join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      left join ${userBookStatus} on ${userBookStatus.bookId} = ${books.id} and ${userBookStatus.userId} = ${userId}
      left join ${userBookRatings} on ${userBookRatings.bookId} = ${books.id} and ${userBookRatings.userId} = ${userId}
      order by ${books.id}
    `);
    return rows.map(mapReadingRow);
  }
}
