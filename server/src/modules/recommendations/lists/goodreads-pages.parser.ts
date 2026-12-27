import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';

import { asRecord } from '../providers/discover-source';
import { cleanClubText, cleanText, splitSeriesTitle, uniqueBooks } from './list-book';
import type { ListBook, ParsedList } from './list-book';
import { CHOICE_MIN_BOOKS, CHOICE_RENAMED_YEAR, GOODREADS_ORIGIN, SHELF_MIN_BOOKS } from './list.config';
import type { ChoiceCategory, GoodreadsShelf } from './list.config';

const OTHER_ROLE = /\((?!goodreads author|editor)[^)]+\)/i;

export function choiceUrl(category: ChoiceCategory, year: number): string {
  const page = year >= CHOICE_RENAMED_YEAR ? `readers-favorite-${category.slug}` : `best-${category.oldSlug ?? category.slug}`;
  return `${GOODREADS_ORIGIN}/choiceawards/${page}-${year}`;
}

export function shelfUrl(shelf: GoodreadsShelf): string {
  return `${GOODREADS_ORIGIN}/shelf/show/${shelf.tag}`;
}

export function similarUrl(workId: string): string {
  return `${GOODREADS_ORIGIN}/book/similar/${workId}`;
}

function canonicalPath($: CheerioAPI): string {
  const href = $('link[rel="canonical"]').attr('href') ?? '';
  return href.startsWith(`${GOODREADS_ORIGIN}/`) ? href.slice(GOODREADS_ORIGIN.length) : '';
}

function bookId(href: string | undefined): string | null {
  return /\/book\/show\/(\d+)/.exec(href ?? '')?.[1] ?? null;
}

export function parseGroupPage(html: string): { name: string; current: ListBook[]; past: ListBook[] } | null {
  const $ = load(html);
  const name = cleanClubText($('meta[property="og:title"]').first().attr('content') || $('title').first().text(), 160)
    .replace(/\s+Group\s*\([\d,]+ Members\)\s*$/i, '')
    .slice(0, 120);
  if (!name || !$('#currentAndUpcoming #currentlyReading, #bookshelf').length) return null;

  const picks = (selector: string, limit: number): ListBook[] =>
    uniqueBooks(
      $(selector)
        .slice(0, limit)
        .toArray()
        .flatMap((row): ListBook[] => {
          const link = $(row).find('a.bookTitle').first();
          const href = link.attr('href');
          const goodreadsBookId = href && /^(?:https:\/\/www\.goodreads\.com)?\/book\/show\/\d{1,12}(?=$|[-./?#])/.test(href) ? bookId(href) : null;
          const label = cleanClubText(link.attr('title'), 500) || cleanClubText(link.text(), 240);
          const split = splitSeriesTitle(label);
          const authorLink = $(row).find('.authorLinks a.authorName').first();
          const author = cleanClubText(authorLink.find('[itemprop="name"]').first().text() || authorLink.text(), 160);
          if (!goodreadsBookId || !split.title || split.title.length > 240 || (split.seriesName?.length ?? 0) > 180) return [];
          return [{ ...split, authors: author ? [author] : [], goodreadsBookId }];
        }),
    );
  return {
    name,
    current: picks('#currentAndUpcoming #currentlyReading .groupBook', 10),
    past: picks('#bookshelf .groupBook', 12),
  };
}

/**
 * The nominees of one category, most votes first, with the winner marked once the page names one.
 * Null for any other page, which includes another category or year served in its place.
 */
export function parseChoicePage(html: string, category: ChoiceCategory, year: number): ParsedList | null {
  const $ = load(html);
  if (!cleanText($('title').first().text()).startsWith(`Readers' Favorite ${category.name} ${year} `)) return null;

  const winnerId = bookId($('.winner a.winningTitle').first().attr('href'));
  const nominees = $('.pollAnswer a.pollAnswer__bookLink')
    .toArray()
    .flatMap((link): ListBook[] => {
      const label = cleanText($(link).find('img').attr('alt'));
      const split = label.lastIndexOf(' by ');
      const author = label.slice(split + 4);
      if (split < 1 || !author) return [];
      const won = winnerId !== null && bookId($(link).attr('href')) === winnerId;
      return [{ ...splitSeriesTitle(label.slice(0, split)), authors: [author], result: won ? 'winner' : 'nominee' }];
    });
  const books = uniqueBooks(nominees);
  if (books.length < CHOICE_MIN_BOOKS) return null;

  return {
    listId: `goodreads-choice:${year}:${category.id}`,
    source: 'goodreads_choice',
    title: `Goodreads Choice ${year}: ${category.name}`,
    lane: category.lane,
    year,
    publishedAt: null,
    url: choiceUrl(category, year),
    books,
  };
}

export function parseShelfPage(html: string, shelf: GoodreadsShelf): ParsedList | null {
  const $ = load(html);
  if (canonicalPath($) !== `/shelf/show/${shelf.tag}`) return null;

  const entries = $('.elementList')
    .toArray()
    .flatMap((element): ListBook[] => {
      const title = cleanText($(element).find('a.bookTitle').first().text());
      const authors = $(element)
        .find('.authorName__container')
        .toArray()
        .filter((credit) => !OTHER_ROLE.test($(credit).text()))
        .map((credit) => cleanText($(credit).find('[itemprop="name"]').first().text()))
        .filter(Boolean);
      return title && authors.length ? [{ ...splitSeriesTitle(title), authors }] : [];
    });
  const books = uniqueBooks(entries);
  if (books.length < SHELF_MIN_BOOKS) return null;

  return {
    listId: `goodreads-shelf:${shelf.tag}`,
    source: 'goodreads_shelf',
    title: `Goodreads shelf: ${shelf.title}`,
    lane: shelf.lane,
    year: null,
    publishedAt: null,
    url: shelfUrl(shelf),
    books,
  };
}

function similarEntries(props: string | undefined): unknown[] {
  try {
    const entries = asRecord(JSON.parse(props ?? ''))?.similarBooks;
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

/** Readers' similar books, closest first, without the book the page is about. */
export function parseSimilarPage(html: string, workId: string): ParsedList | null {
  const $ = load(html);
  const rows = $('[data-react-class="ReactComponents.SimilarBooksList"] .responsiveBook').toArray();
  const books = rows.length
    ? rows.slice(1).flatMap((row): ListBook[] => {
        const title = cleanText($(row).find('[itemprop="url"] > [itemprop="name"]').first().text());
        const author = cleanText($(row).find('.authorName, [itemprop="author"] [itemprop="name"]').first().text());
        return title && author ? [{ ...splitSeriesTitle(title), authors: [author] }] : [];
      })
    : $('[data-react-class="ReactComponents.SimilarBooksList"]')
        .toArray()
        .flatMap((element) => similarEntries($(element).attr('data-react-props')))
        .slice(1)
        .flatMap((value): ListBook[] => {
          const book = asRecord(asRecord(value)?.book);
          const title = cleanText(book?.title);
          const author = cleanText(asRecord(book?.author)?.name);
          const id = String(book?.workId);
          return title && author && id !== workId ? [{ ...splitSeriesTitle(title), authors: [author] }] : [];
        });
  if (!books.length) return null;

  return {
    listId: `goodreads-similar:${workId}`,
    source: 'goodreads_similar',
    title: cleanText($('title').first().text()),
    lane: null,
    year: null,
    publishedAt: null,
    url: similarUrl(workId),
    books: uniqueBooks(books),
  };
}

/** A Goodreads reader-made list that holds a book, as the book's "lists" page names it. */
export interface ReaderList {
  id: string;
  /** The list's own path, which Goodreads redirects a bare id to. */
  path: string;
  title: string;
  books: number;
  voters: number;
}

export function bookListsUrl(bookId: string): string {
  return `${GOODREADS_ORIGIN}/list/book/${bookId}`;
}

export function readerListUrl(list: Pick<ReaderList, 'path'>): string {
  return `${GOODREADS_ORIGIN}${list.path}`;
}

const LIST_PATH = /^\/list\/show\/(\d{1,12})(\.[A-Za-z0-9_%.-]*)?/;
const LIST_DETAILS = /out of\s+([\d,]+)\s+books?\s*(?:—|&mdash;)?\s*([\d,]+)\s+voters?/i;

function count(text: string): number {
  return Number(text.replaceAll(',', ''));
}

/** The reader-made lists on a book's "lists" page, in Goodreads' order. A page that isn't one reads as no lists. */
export function parseBookListsPage(html: string): ReaderList[] {
  const $ = load(html);
  const seen = new Set<string>();
  return $('a.listTitle')
    .toArray()
    .flatMap((link): ReaderList[] => {
      const href = ($(link).attr('href') ?? '').split('#')[0];
      const match = LIST_PATH.exec(href);
      const details = LIST_DETAILS.exec(cleanText($(link).nextAll('.listFullDetails').first().text()));
      const title = cleanText($(link).text());
      if (!match || !details || !title || seen.has(match[1])) return [];
      seen.add(match[1]);
      return [{ id: match[1], path: match[0], title, books: count(details[1]), voters: count(details[2]) }];
    });
}

/** The books on the first page of a reader-made list, highest voted first. */
export function parseReaderListPage(html: string): ListBook[] {
  const $ = load(html);
  const entries = $('tr[itemtype="http://schema.org/Book"]')
    .toArray()
    .flatMap((row): ListBook[] => {
      const title = cleanText($(row).find('a.bookTitle').first().text());
      const authors = $(row)
        .find('.authorName__container')
        .toArray()
        .filter((credit) => !OTHER_ROLE.test($(credit).text()))
        .map((credit) => cleanText($(credit).find('[itemprop="name"]').first().text()))
        .filter(Boolean);
      return title && authors.length ? [{ ...splitSeriesTitle(title), authors }] : [];
    });
  return uniqueBooks(entries);
}
