import { parseSeriesIndex } from '@bookorbit/types';

import { shownTitle } from '../pipeline/work-identity';
import { asRecord } from '../providers/discover-source';
import { cleanText, uniqueBooks, type ListBook, type ParsedList } from './list-book';
import { HARDCOVER_MIN_BOOKS, HARDCOVER_SITE_ORIGIN } from './list.config';

export const HARDCOVER_TRENDING_ID = 'hardcover:trending';
const MAX_URL_LENGTH = 2048;

/** The fields each trending book needs. */
export const HARDCOVER_LIST_BOOK_FIELDS = `
  id
  title
  cached_contributors
  featured_book_series { position series { name } }
  image { url }
`;

function authorsOf(contributors: unknown): string[] {
  if (!Array.isArray(contributors)) return [];
  // A contribution of null is the author; narrators, translators and illustrators name theirs.
  const authors = contributors.flatMap((value) => {
    const contributor = asRecord(value);
    const role = contributor?.contribution;
    if (role != null && (typeof role !== 'string' || role.trim().toLowerCase() !== 'author')) return [];
    const name = cleanText(asRecord(contributor?.author)?.name);
    return name ? [name] : [];
  });
  return [...new Set(authors)];
}

function coverOf(image: unknown): string | undefined {
  const url = asRecord(image)?.url;
  return typeof url === 'string' && url.startsWith('https://') && url.length <= MAX_URL_LENGTH ? url : undefined;
}

export function readHardcoverBook(value: unknown): ListBook | null {
  const book = asRecord(value);
  const title = shownTitle(cleanText(book?.title));
  const authors = authorsOf(book?.cached_contributors);
  if (!book || !title || !authors.length) return null;
  const featured = asRecord(book.featured_book_series);
  const seriesName = cleanText(asRecord(featured?.series)?.name) || null;
  const coverUrl = coverOf(book.image);
  return {
    title,
    authors,
    seriesName,
    seriesIndex: seriesName ? parseSeriesIndex(featured?.position) : null,
    ...(coverUrl ? { coverUrl } : {}),
  };
}

/** Trending ids in Hardcover's ranked order; null when the answer is not one. */
export function readTrendingIds(body: unknown): number[] | null {
  const trending = asRecord(asRecord(asRecord(body)?.data)?.books_trending);
  if (!trending || trending.error || !Array.isArray(trending.ids)) return null;
  return trending.ids.filter((id): id is number => Number.isSafeInteger(id) && id > 0);
}

/** The trending books, in the order of [ids], or null when too few could be read. */
export function parseHardcoverTrending(body: unknown, ids: number[], now: Date): ParsedList | null {
  const books = asRecord(asRecord(body)?.data)?.books;
  if (!Array.isArray(books)) return null;
  const byId = new Map(books.flatMap((value) => (typeof asRecord(value)?.id === 'number' ? [[asRecord(value)!.id as number, value]] : [])));
  const read = uniqueBooks(ids.flatMap((id) => readHardcoverBook(byId.get(id)) ?? []));
  if (read.length < HARDCOVER_MIN_BOOKS) return null;
  return {
    listId: HARDCOVER_TRENDING_ID,
    source: 'hardcover',
    title: 'Hardcover: trending this month',
    lane: null,
    year: null,
    publishedAt: now.toISOString(),
    url: `${HARDCOVER_SITE_ORIGIN}/trending/month`,
    books: read,
  };
}
