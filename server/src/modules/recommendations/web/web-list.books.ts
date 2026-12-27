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

/**
 * Keeps only what the page itself says. A title must be on the page word for word; a credited author too, or the
 * book goes, as a made-up author means a made-up entry. A series the page does not name is forgotten, not trusted.
 */
export function checkExtraction(extraction: Extraction, text: string): CheckedPage {
  const page = normalizeText(text);
  const seen = new Set<string>();
  const books: CheckedBook[] = [];
  const dropped: DroppedBook[] = [];
  const drop = (book: ExtractedBook, reason: DroppedBook['reason']) => dropped.push({ title: book.title, reason });
  for (const book of extraction.books) {
    if (book.title.length > MAX_TITLE) drop(book, 'too_long');
    else if (!onPage(book.title, page)) drop(book, 'not_on_page');
    else if (book.author && !onPage(book.author, page)) drop(book, 'author_not_on_page');
    else {
      const key = normalizeText(book.series || book.title);
      if (seen.has(key)) {
        drop(book, 'duplicate');
        continue;
      }
      seen.add(key);
      const series = book.series && onPage(book.series, page) ? book.series : null;
      books.push({ title: book.title, author: book.author, series });
    }
  }
  return { isList: extraction.isList && books.length >= WEB_MIN_BOOKS, books, dropped };
}
