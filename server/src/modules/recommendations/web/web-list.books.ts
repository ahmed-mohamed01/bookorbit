import { authorSurname } from '../opinions/opinion-sources';
import type { ExtractedBook, Extraction } from './web-list.extractor';
import { WEB_MIN_BOOKS } from './web-lists.config';
import type { BookAnchor } from './web-queries';

export interface CheckedBook {
  title: string;
  author: string;
  /** Set when the page names the entry as a series, so the lookup can take its first book. */
  series: string | null;
}

export interface DroppedBook {
  title: string;
  reason: 'not_on_page' | 'author_not_on_page' | 'duplicate' | 'too_long';
}

export interface CheckedPage {
  isList: boolean;
  books: CheckedBook[];
  dropped: DroppedBook[];
}

const MAX_TITLE = 200;

/** Lower case ASCII words, so "The Way of Kings" matches "THE WAY OF KINGS" and "Kings’" matches "Kings'". */
export function normalizeText(value: string): string {
  return ` ${value
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
}

function onPage(value: string, page: string): boolean {
  const words = normalizeText(value);
  return words.trim().length > 0 && page.includes(words);
}

export function mentionsAnchor(anchor: BookAnchor, text: string): boolean {
  const page = normalizeText(text);
  return (
    (anchor.seriesName !== null && onPage(anchor.seriesName, page)) ||
    anchor.authors.some((author) => onPage(author, page) || onPage(authorSurname(author), page))
  );
}

export function entryKey(book: CheckedBook): string {
  return [book.title, book.author, book.series ?? ''].map(normalizeText).join('|');
}

export function compatibleEntry(left: CheckedBook, right: CheckedBook): boolean {
  return (
    normalizeText(left.title) === normalizeText(right.title) &&
    (!left.author || !right.author || normalizeText(left.author) === normalizeText(right.author)) &&
    (!left.series || !right.series || normalizeText(left.series) === normalizeText(right.series))
  );
}

export function addArticleEntry(books: CheckedBook[], book: CheckedBook): boolean {
  const exact = entryKey(book);
  const duplicates = books.filter((previous) => compatibleEntry(previous, book));
  const previous = duplicates.find((entry) => entryKey(entry) === exact) ?? (duplicates.length === 1 ? duplicates[0] : undefined);
  if (previous) {
    previous.author ||= book.author;
    previous.series ??= book.series;
    return false;
  }
  books.push(book);
  return true;
}

const NUMBERED_HEADING = /^(?:#(\d+)|(\d+)[.)]?)(?:\s+|$)(.*)$/;
const QUOTED_TITLE = /^(?:‘(.+)’|“(.+)”|'(.+)'|"(.+)")$/;
const BYLINE = /\s+(?:by\s+|[-\u2013\u2014]\s+)([\p{L}\p{N}][\p{L}\p{N}.'’ -]*)$/iu;

export function namedCount(entries: CheckedBook[], headings: string[], text = ''): number {
  const known = new Set(entries.map((entry) => normalizeText(entry.title)));
  // A complete run of headings can distinguish an article's entries from a numbered contents list.
  const headingCount = numberedCount(headings, known, entries.length, false);
  if (headingCount > entries.length) return headingCount;
  return numberedCount(text.split('\n'), known, entries.length, true);
}

function numberedCount(lines: string[], known: Set<string>, minimum: number, adjacent: boolean): number {
  const numbers = new Set<number>();
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const match = NUMBERED_HEADING.exec(line);
    if (!match) continue;
    const label = match[3] || (adjacent ? lines[index + 1] : undefined);
    if (!label || (!match[3] && NUMBERED_HEADING.test(label))) continue;
    const number = Number(match[1] ?? match[2]);
    const byline = BYLINE.exec(label);
    const name = byline ? label.slice(0, byline.index) : label;
    const quoted = QUOTED_TITLE.exec(name);
    const key = normalizeText(quoted?.slice(1).find(Boolean) ?? name);
    // A missed entry needs independent title evidence. A bare numbered step is not enough.
    if (!known.has(key) && !quoted && !byline) continue;
    if (numbers.has(number) || seen.has(key)) continue;
    numbers.add(number);
    seen.add(key);
  }
  const sequence = [...numbers];
  const ascending = sequence[0] === 1;
  return sequence.length >= minimum &&
    [...known].every((key) => seen.has(key)) &&
    sequence.every((number, index) => number === (ascending ? index + 1 : sequence.length - index))
    ? sequence.length
    : minimum;
}

/**
 * Keeps only what the page itself says. A title must be on the page word for word; a credited author too, or the
 * book goes, as a made-up author means a made-up entry. A series the page does not name is forgotten, not trusted.
 */
export function checkExtraction(extraction: Extraction, text: string): CheckedPage {
  const page = normalizeText(text);
  const books: CheckedBook[] = [];
  const dropped: DroppedBook[] = [];
  const drop = (book: ExtractedBook, reason: DroppedBook['reason']) => dropped.push({ title: book.title, reason });
  for (const book of extraction.books) {
    if (book.title.length > MAX_TITLE) drop(book, 'too_long');
    else if (!onPage(book.title, page)) drop(book, 'not_on_page');
    else if (book.author && !onPage(book.author, page)) drop(book, 'author_not_on_page');
    else {
      const series = book.series && onPage(book.series, page) ? book.series : null;
      if (!addArticleEntry(books, { title: book.title, author: book.author, series })) drop(book, 'duplicate');
    }
  }
  return { isList: extraction.isList && books.length >= WEB_MIN_BOOKS, books, dropped };
}
