import { Inject, Injectable } from '@nestjs/common';
import { BOOK_REQUEST_FORMATS_BY_MEDIA_KIND, type ContentFilterRules } from '@bookorbit/types';
import { and, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import { authors, bookAuthors, bookFiles, bookMetadata, books } from '../../db/schema';
import type * as schema from '../../db/schema';
import type { BuiltItem } from './pipeline/pick-scoring';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';

const FORMATS = [...BOOK_REQUEST_FORMATS_BY_MEDIA_KIND.ebook, ...BOOK_REQUEST_FORMATS_BY_MEDIA_KIND.audiobook];

export type OwnershipCandidate = {
  bookId: number;
  title: string | null;
  authors: string[];
  audibleId: string | null;
  formats: NonNullable<(typeof bookFiles.$inferSelect)['format']>[];
};

// Use a broad author lookup in SQL, then confirm the exact author and title through sameWork.
function lookupAuthorToken(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

@Injectable()
export class DiscoverOwnershipRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async candidates(items: BuiltItem[], libraryIds: number[], filters: ContentFilterRules): Promise<OwnershipCandidate[]> {
    if (libraryIds.length === 0) return [];

    const asins = [...new Set(items.map(({ audibleId }) => normalizeDiscoverAsin(audibleId)).filter((asin) => asin !== null))];
    const authorTokens = [...new Set(items.flatMap(({ authors: names }) => names.map(lookupAuthorToken)).filter(Boolean))];
    if (asins.length === 0 && authorTokens.length === 0) return [];

    const audibleKey = sql<string>`upper(trim(${bookMetadata.audibleId}))`;
    const authorKey = sql<string>`regexp_replace(lower(normalize(${authors.name}, NFKD)), '[^[:alnum:]]', '', 'g')`;
    const { rows } = await this.db.execute<OwnershipCandidate>(sql`
      with candidates as (
        select ${bookMetadata.bookId} from ${bookMetadata} where ${inArray(audibleKey, asins)}
        union
        select ${bookAuthors.bookId} from ${authors}
        inner join ${bookAuthors} on ${authors.id} = ${bookAuthors.authorId}
        where ${inArray(authorKey, authorTokens)}
      )
      select ${books.id} as "bookId", ${bookMetadata.title} as title, ${bookMetadata.audibleId} as "audibleId",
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
      inner join ${bookFiles} on ${bookFiles.bookId} = ${books.id} and ${bookFiles.role} = ${'content'}
      where ${and(
        inArray(books.libraryId, libraryIds),
        sql`${books.status} = ${'present'}`,
        inArray(bookFiles.format, FORMATS),
        ...buildContentFilterClauses(filters, this.db),
      )}
      group by ${books.id}, ${bookMetadata.title}, ${bookMetadata.audibleId}
      order by ${books.id}
    `);
    return rows;
  }
}
