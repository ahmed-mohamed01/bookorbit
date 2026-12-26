import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';

import { asRecord } from '../providers/discover-source';
import { cleanText, splitSeriesTitle, uniqueBooks } from './list-book';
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
