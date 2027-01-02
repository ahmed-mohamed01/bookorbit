import { Inject, Injectable } from '@nestjs/common';
import { BOOK_REQUEST_FORMATS_BY_MEDIA_KIND, type ContentFilterRules } from '@bookorbit/types';
import { and, eq, gt, inArray, or, sql, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { canonicalIsbn13 } from '../../common/text-match/isbn-normalize';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import { authors, bookAuthors, bookCommunityRatings, bookFiles, bookMetadata, books } from '../../db/schema';
import type * as schema from '../../db/schema';
import type { SeedWork } from './pipeline/pick-scoring';
import { authorToken } from './pipeline/work-identity';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';

const FORMATS = [...BOOK_REQUEST_FORMATS_BY_MEDIA_KIND.ebook, ...BOOK_REQUEST_FORMATS_BY_MEDIA_KIND.audiobook];

/** What identifies a book to look for in the library. */
export type WantedWork = SeedWork & { subtitle?: string | null; isbn13?: string | null; seriesName?: string | null; seriesIndex?: string | null };

export type OwnershipCandidate = {
  bookId: number;
  title: string | null;
  subtitle: string | null;
  seriesName?: string | null;
  seriesIndex?: string | null;
  authors: string[];
  audibleId: string | null;
  isbn13: string | null;
  formats: NonNullable<(typeof bookFiles.$inferSelect)['format']>[];
};

/** A library book's ids and one site's rating of it: a book with ratings from two sites has two rows, one with none a single row. */
export interface SavedSiteData {
  bookId: number;
  title: string | null;
  audibleId: string | null;
  goodreadsId: string | null;
  amazonId: string | null;
  provider: string | null;
  rating: number | null;
  count: number | null;
}

const RATING_SITES = ['hardcover', 'goodreads', 'amazon'];

// A broad author lookup; sameWork then confirms the exact author and title. PostgreSQL folds both sides, because
// its letters include the vowel marks of scripts such as Devanagari and JavaScript's do not.
function authorLookupKey(name: SQLWrapper) {
  return sql<string>`regexp_replace(lower(normalize(${name}, NFKD)), '[^[:alnum:]]', '', 'g')`;
}

@Injectable()
export class DiscoverOwnershipRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  /** Only for books already checked against what the reader may open: nothing here looks at access. */
  async savedSiteData(bookIds: number[]): Promise<SavedSiteData[]> {
    if (bookIds.length === 0) return [];
    const { bookId, title, audibleId, goodreadsId, amazonId } = bookMetadata;
    const ratings = bookCommunityRatings;
    return this.db
      .select({ bookId, title, audibleId, goodreadsId, amazonId, provider: ratings.provider, rating: ratings.rating, count: ratings.ratingCount })
      .from(bookMetadata)
      .leftJoin(bookCommunityRatings, and(eq(ratings.bookId, bookId), inArray(ratings.provider, RATING_SITES)))
      .where(inArray(bookId, bookIds))
      .orderBy(bookId, ratings.provider);
  }

  /** With `anyCopy`, a book counts whatever its status or formats; `libraryIds` of null then means every library. */
  async candidates(
    items: WantedWork[],
    libraryIds: number[] | null,
    filters: ContentFilterRules,
    page?: { after: number; size: number },
    anyCopy = false,
  ): Promise<OwnershipCandidate[]> {
    if (libraryIds?.length === 0) return [];

    const asins = [...new Set(items.map(({ audibleId }) => normalizeDiscoverAsin(audibleId)).filter((asin) => asin !== null))];
    const isbns = [...new Set(items.flatMap(({ isbn13 }) => canonicalIsbn13(isbn13) ?? []))];
    const authorNames = [...new Set(items.flatMap(({ authors: names }) => names.filter(authorToken)))];
    if (asins.length === 0 && isbns.length === 0 && authorNames.length === 0) return [];

    const audibleKey = sql<string>`upper(trim(${bookMetadata.audibleId}))`;
    const isbnKey = sql<string>`regexp_replace(${bookMetadata.isbn13}, '[^0-9]', '', 'g')`;
    const authorKey = authorLookupKey(authors.name);
    const authorKeys = authorNames.map((name) => authorLookupKey(sql`${name}::text`));
    const { rows } = await this.db.execute<OwnershipCandidate>(sql`
      with candidates as (
        select ${bookMetadata.bookId} from ${bookMetadata} where ${and(or(inArray(audibleKey, asins), inArray(isbnKey, isbns)), page && gt(bookMetadata.bookId, page.after))}
        union
        select ${bookAuthors.bookId} from ${authors}
        inner join ${bookAuthors} on ${authors.id} = ${bookAuthors.authorId}
        where ${and(inArray(authorKey, authorKeys), sql`${authorKey} <> ''`, page && gt(bookAuthors.bookId, page.after))}
      )
      select ${books.id} as "bookId", ${bookMetadata.title} as title, ${bookMetadata.subtitle} as subtitle,
        ${bookMetadata.seriesName} as "seriesName", ${bookMetadata.seriesIndex} as "seriesIndex", ${bookMetadata.audibleId} as "audibleId", ${bookMetadata.isbn13} as isbn13,
        array(
          select ${authors.name}
          from ${bookAuthors}
          inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
          where ${bookAuthors.bookId} = ${books.id}
        ) as authors,
        array_agg(distinct ${bookFiles.format}) as formats
      from candidates
      inner join ${books} on ${books.id} = candidates.book_id
      inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      ${anyCopy ? sql`left` : sql`inner`} join ${bookFiles} on ${bookFiles.bookId} = ${books.id} and ${bookFiles.role} = ${'content'}
      where ${and(
        sql`true`,
        libraryIds ? inArray(books.libraryId, libraryIds) : undefined,
        anyCopy ? undefined : sql`${books.status} = ${'present'}`,
        anyCopy ? undefined : inArray(bookFiles.format, FORMATS),
        ...buildContentFilterClauses(filters, this.db),
      )}
      group by ${books.id}, ${bookMetadata.title}, ${bookMetadata.subtitle}, ${bookMetadata.audibleId}, ${bookMetadata.isbn13}, ${bookMetadata.seriesName}, ${bookMetadata.seriesIndex}
      order by ${books.id}
      ${page ? sql`limit ${page.size}` : sql.empty()}
    `);
    return rows;
  }
}
