import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { asRecord } from '../providers/discover-source';
import { parseAuthors } from './list-authors';
import { cleanText, splitSeriesTitle, uniqueBooks } from './list-book';
import type { ListBook, ListLane, ParsedList } from './list-book';
import { NPR_MIN_BOOKS, NPR_ORIGIN } from './list.config';

const SPECULATIVE = 'sci fi, fantasy & speculative fiction';
const NONFICTION = 'nonfiction';
const FICTION = 'fiction';
const COOKBOOKS = 'cookbooks & food';
const EXCLUDED = ['kids’ books', 'comics & graphic novels'];

export const NPR_CATEGORIES: readonly { id: string; tag: string; title: string; lane: ListLane | null }[] = [
  { id: 'sff', tag: SPECULATIVE, title: 'Sci-fi & fantasy', lane: null },
  { id: 'nonfiction', tag: NONFICTION, title: 'Nonfiction', lane: 'nonfiction' },
];

interface TaggedBook {
  book: ListBook;
  tags: Set<string>;
}

// NPR names a cover by ISBN, or by an ID of its own; anything else is not built into a URL.
const COVER_ID = /^[0-9A-Za-z-]{1,40}$/;

function readEntry(value: unknown, year: number): TaggedBook[] {
  const entry = asRecord(value);
  const title = cleanText(entry?.title);
  const authors = parseAuthors(cleanText(entry?.author));
  if (!entry || !title || !authors.length || !Array.isArray(entry.tags)) return [];
  const tags = new Set(entry.tags.map((tag) => cleanText(tag).toLowerCase().replace(/'/g, '’')));
  // The cover is named by ISBN, or by an ID of NPR's own for a book that had none yet.
  const cover = cleanText(entry.cover);
  const isbn13 = canonicalIsbn13(cover);
  const coverUrl = COVER_ID.test(cover) ? `${NPR_ORIGIN}/best-books/assets/synced/covers/${year}/${cover}.jpg` : undefined;
  return [{ book: { ...splitSeriesTitle(title), authors, ...(isbn13 ? { isbn13 } : {}), ...(coverUrl ? { coverUrl } : {}) }, tags }];
}

function belongs({ tags }: TaggedBook, tag: string): boolean {
  if (!tags.has(tag) || EXCLUDED.some((excluded) => tags.has(excluded))) return false;
  // On a novel the food tag says what it is about, not that it is a cookbook.
  return !tags.has(COOKBOOKS) || tags.has(FICTION);
}

/** One year of NPR's Books We Love, or null when the file is not one. */
export function parseNprYear(file: unknown, year: number): ParsedList[] | null {
  if (!Array.isArray(file)) return null;
  const entries = file.flatMap((entry) => readEntry(entry, year));
  const lists = NPR_CATEGORIES.map(({ id, tag, title, lane }): ParsedList => ({
    listId: `npr:${year}:${id}`,
    source: 'npr',
    title: `NPR Books We Love ${year}: ${title}`,
    lane,
    year,
    publishedAt: null,
    url: `${NPR_ORIGIN}/best-books/#view=covers&year=${year}`,
    books: uniqueBooks(entries.filter((entry) => belongs(entry, tag)).map(({ book }) => book)),
  })).filter(({ books }) => books.length >= NPR_MIN_BOOKS);
  return lists.length ? lists : null;
}
