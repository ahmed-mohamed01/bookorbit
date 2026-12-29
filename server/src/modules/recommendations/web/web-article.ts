import type { ListBook } from '../lists/list-book';
import type { ListDetail, StoredList } from '../lists/list-store.repository';
import { authorToken, sameWork, seriesToken, workKey } from '../pipeline/work-identity';
import { compatibleEntry, entryKey, type CheckedBook } from './web-list.books';
import { WEB_DAY_MS } from './web-lists.config';

/** `seenAt` is when an article first had a book that was not matched at once, so matching it later does not make it new. */
export type ArticleEntry = CheckedBook & { seenAt?: string } & (
    | {
        key: string;
        /** The later volume the article names, when `key` is its series' first book. */
        volume?: ListDetail;
      }
    | { retryAt: string; misses: number }
  );
export interface WebArticle {
  count: number | null;
  entries: ArticleEntry[];
  /** Tries of a reread of an older list that could not yet replace its books. */
  unfinished?: number;
}

export function articleAuthors(author: string): string[] {
  return author.split(/\s*(?:&|\band\b|,)\s*/i).filter(Boolean);
}

export function retryEntry(book: CheckedBook, now: Date, previous?: ArticleEntry, missed = false): ArticleEntry {
  const misses = (previous && 'misses' in previous ? previous.misses : 0) + Number(missed);
  const days = missed ? Math.min(30, 7 * 2 ** (misses - 1)) : 1;
  const seenAt = previous ? previous.seenAt : now.toISOString();
  const retryAt = new Date(now.getTime() + days * WEB_DAY_MS).toISOString();
  return { title: book.title, author: book.author, series: book.series, retryAt, misses, ...(seenAt ? { seenAt } : {}) };
}

export function articleMatches(list?: StoredList): Map<string, { book: ListBook; detail: ListDetail | null }> {
  return new Map(
    list?.books.map((book, index) => {
      const detail = list.details[index] ?? null;
      return [detail?.workKey ?? workKey(book), { book, detail }];
    }),
  );
}

export function orderedMatches(entries: ArticleEntry[], matches: ReturnType<typeof articleMatches>) {
  const keys = new Set(entries.flatMap((entry) => ('key' in entry ? [entry.key] : [])));
  const books: ListBook[] = [];
  const details: (ListDetail | null)[] = [];
  for (const key of keys) {
    const matched = matches.get(key);
    if (!matched) continue;
    books.push(matched.book);
    details.push(matched.detail);
  }
  return { books, details };
}

export function rememberMatch(
  book: CheckedBook,
  detail: ListDetail,
  matches: ReturnType<typeof articleMatches>,
  refresh = false,
  { volume, seenAt }: { volume?: ListDetail; seenAt?: string } = {},
): ArticleEntry {
  const { title, authors, seriesName, seriesIndex, workKey: key } = detail;
  if (refresh || !matches.has(key)) matches.set(key, { book: { title, authors, seriesName, seriesIndex }, detail });
  return { title: book.title, author: book.author, series: book.series, key, ...(volume ? { volume } : {}), ...(seenAt ? { seenAt } : {}) };
}

export function previousEntry(
  book: CheckedBook,
  previous: Map<string, ArticleEntry>,
  legacy: ReturnType<typeof articleMatches>,
): ArticleEntry | undefined {
  const entry = previous.get(entryKey(book));
  if (entry) return entry;
  const compatible = [...previous.values()].filter((old) => compatibleEntry(old, book));
  if (compatible.length === 1) return compatible[0];
  const ref = { title: book.title, authors: articleAuthors(book.author) };
  const series = book.series ? seriesToken(book.series) : '';
  const authors = new Set(ref.authors.map(authorToken).filter(Boolean));
  const matches = [...legacy].filter(
    ([, { book: saved }]) =>
      sameWork(ref, saved) ||
      (series &&
        saved.seriesName &&
        seriesToken(saved.seriesName) === series &&
        Number(saved.seriesIndex) === 1 &&
        saved.authors.some((name) => authors.has(authorToken(name)))),
  );
  return matches.length === 1 ? { ...book, key: matches[0][0] } : undefined;
}
