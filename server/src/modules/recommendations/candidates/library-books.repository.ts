import { Inject, Injectable } from '@nestjs/common';
import { and, gt, isNotNull, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { openableBooks, type BookAccessScope } from '../../../common/book-clues/book-clues';
import { DB } from '../../../db';
import { authors, bookAuthors, bookMetadata, books } from '../../../db/schema';
import type * as schema from '../../../db/schema';
import type { LibraryVolume } from './library-units';

const PAGE = 1_000;
/** Past this many books a library's later ones get no list. */
const MAX_BOOKS = 50_000;

/** Every book of the libraries by name, whether or not anybody opened it. */
@Injectable()
export class LibraryBooksRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  /** Those one account may open, or without `access` every book on the server. */
  async *pages(access?: BookAccessScope): AsyncGenerator<LibraryVolume[]> {
    for (let after = 0, read = 0; read < MAX_BOOKS;) {
      const { rows } = await this.db.execute<Record<string, unknown> & LibraryVolume & { bookId: number }>(sql`
        select ${books.id} as "bookId", ${bookMetadata.title} as "title", ${bookMetadata.seriesName} as "seriesName",
          ${bookMetadata.seriesIndex} as "seriesIndex", ${bookMetadata.audibleId} as "audibleId", ${bookMetadata.language} as "language",
          array(
            select ${authors.name} from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
            where ${bookAuthors.bookId} = ${books.id} order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId}
          ) as "authors"
        from ${books}
        inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        where ${and(gt(books.id, after), isNotNull(bookMetadata.title), access ? openableBooks(this.db, access) : ne(books.status, 'processing'))}
        order by ${books.id}
        limit ${PAGE}
      `);
      if (rows.length)
        yield rows.map(({ title, authors, seriesName, seriesIndex, audibleId, language }) => ({
          title,
          authors,
          seriesName,
          seriesIndex,
          audibleId,
          language,
        }));
      if (rows.length < PAGE) return;
      read += rows.length;
      after = rows.at(-1)!.bookId;
    }
  }
}
