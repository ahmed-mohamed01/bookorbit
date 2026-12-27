import { parseSeriesIndex } from '@bookorbit/types';

import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import { shownTitle, workKey } from '../pipeline/work-identity';

export type ListLane = 'litrpg' | 'science_fiction' | 'fantasy' | 'nonfiction';
/** web: a list a web search found, stored as "<site name>: <page title>". */
export type ListSource = 'npr' | 'goodreads_choice' | 'goodreads_shelf' | 'goodreads_similar' | 'guardian' | 'hardcover' | 'web' | 'book_clubs';

export interface ListBook {
  title: string;
  authors: string[];
  seriesName: string | null;
  /** Null for a book outside a series and for a volume that covers several numbers. */
  seriesIndex: string | null;
  isbn13?: string;
  goodreadsBookId?: string;
  clubName?: string;
  /** Only for a list that picks a winner. */
  result?: 'winner' | 'nominee';
  /** The source's own picture of the cover, which wins over any provider's. */
  coverUrl?: string;
}

export interface ParsedList {
  listId: string;
  source: ListSource;
  title: string;
  /** Null when the list mixes lanes. */
  lane: ListLane | null;
  /** The year the list is for, when it is a yearly one. */
  year: number | null;
  publishedAt: string | null;
  url: string;
  /** In the source's own order. */
  books: ListBook[];
}

/** Longer than any title or credit, so a page that has changed cannot pass its prose off as one. */
const MAX_TEXT_LENGTH = 1000;
const ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z]\w*);/i;
const SERIES_NOTE = /\s*\(((?:[^()]|\([^()]*\))*#\s*\d(?:[^()]|\([^()]*\))*)\)\s*$/;
const SERIES_MEMBERSHIP = /^([^;#]+?),?\s*#\s*(\d[\d.]*(?:\s*[-\u2013]\s*\d[\d.]*)?)/;

export function cleanText(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) return '';
  return (ENTITY.test(value) ? htmlToPlainText(value) : value).replace(/\s+/g, ' ').trim();
}

export function cleanClubText(value: unknown, limit: number): string {
  return cleanText(value)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .slice(0, limit);
}

/** Goodreads writes a book's series after its title, as in "Unsouled (Cradle, #1)". */
export function splitSeriesTitle(value: string): Pick<ListBook, 'title' | 'seriesName' | 'seriesIndex'> {
  const full = cleanText(value);
  const note = SERIES_NOTE.exec(full);
  const membership = note && SERIES_MEMBERSHIP.exec(note[1]);
  if (!note?.index || !membership) return { title: shownTitle(full), seriesName: null, seriesIndex: null };
  return { title: shownTitle(full.slice(0, note.index)), seriesName: membership[1].trim(), seriesIndex: parseSeriesIndex(membership[2]) };
}

export function uniqueBooks(books: ListBook[]): ListBook[] {
  const seen = new Set<string>();
  return books.filter((book) => {
    const key = `${workKey(book)} ${book.seriesIndex ?? ''}`;
    return !seen.has(key) && !!seen.add(key);
  });
}
