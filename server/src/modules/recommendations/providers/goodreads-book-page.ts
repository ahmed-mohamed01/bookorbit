import { GOODREADS_CACHE_VERSION } from '../discover.constants';
import type { DiscoverCache } from '../discover-cache';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import { storable, usableReview, type ReaderReview } from '../feel/reader-reviews';
import { cleanClubText } from '../lists/list-book';
import { GOODREADS_ORIGIN } from '../lists/list.config';
import { asRecord } from './discover-source';

export const GOODREADS_HOST = new URL(GOODREADS_ORIGIN).hostname;
export const GOODREADS_PAGES = 'goodreads-page';
export const GOODREADS_REVIEW_MARKER_PREFIX = 'reviews:';
const MAX_REVIEWS = 30;
const MAX_GENRES = 15;
const MAX_GENRE_CHARACTERS = 60;

export interface GoodreadsBookPage {
  workId: string | null;
  genres: string[];
  reviews: ReaderReview[];
  /** Why there are no genres and reviews: the page's data was not found, or it is about another book than asked. */
  problem?: 'unreadable' | 'other book';
}

export type SavedBookPage = Pick<GoodreadsBookPage, 'genres' | 'reviews'> & { savedAt: number };

/** Reads what it can: a page whose layout changed gives no genres or reviews, never an error. */
export function parseGoodreadsBookPage(html: string, bookId?: string): GoodreadsBookPage {
  const workId = /"__typename":"Work","id":"[^"]+","legacyId":(\d{1,12})(?=[,}])/.exec(html)?.[1] ?? null;
  const state = pageState(html);
  const book = mainBook(state);
  if (!book) return { workId, genres: [], reviews: [], problem: 'unreadable' };
  if (bookId && typeof book.legacyId === 'number' && String(book.legacyId) !== bookId) {
    return { workId, genres: [], reviews: [], problem: 'other book' };
  }
  return { workId, genres: pageGenres(book), reviews: pageReviews(state) };
}

function pageState(html: string): Record<string, unknown> {
  const json = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  try {
    const props = asRecord(asRecord(JSON.parse(json ?? ''))?.props);
    return asRecord(asRecord(props?.pageProps)?.apolloState) ?? {};
  } catch {
    return {};
  }
}

/** The page also names other books, so the main one is found by the page's own query. */
function mainBook(state: Record<string, unknown>): Record<string, unknown> | undefined {
  return Object.entries(asRecord(state.ROOT_QUERY) ?? {})
    .filter(([query]) => query.startsWith('getBook'))
    .map(([, answer]) => asRecord(state[String(asRecord(answer)?.__ref)]))
    .find((entry) => entry?.__typename === 'Book');
}

function pageGenres(book: Record<string, unknown>): string[] {
  const rows: unknown[] = Array.isArray(book.bookGenres) ? book.bookGenres : [];
  const names = rows.map((row) => storable(cleanClubText(asRecord(asRecord(row)?.genre)?.name, MAX_GENRE_CHARACTERS))).filter(Boolean);
  return [...new Set(names)].slice(0, MAX_GENRES);
}

function pageReviews(state: Record<string, unknown>): ReaderReview[] {
  const rows = Object.values(state)
    .flatMap((value) => {
      const row = asRecord(value);
      if (row?.__typename !== 'Review' || row.spoilerStatus === true) return [];
      const { id, text, rating, likeCount } = row;
      if (typeof id !== 'string' || !id || typeof text !== 'string') return [];
      if (typeof rating !== 'number' || !(rating > 0 && rating <= 5)) return [];
      return [{ id: storable(id), text, rating, likes: typeof likeCount === 'number' && likeCount > 0 ? likeCount : 0 }];
    })
    .sort((a, b) => b.likes - a.likes);
  const reviews: ReaderReview[] = [];
  for (const row of rows) {
    if (reviews.length === MAX_REVIEWS) break;
    const text = plainReview(row.text);
    if (text) reviews.push({ ...row, text });
  }
  return reviews;
}

function plainReview(html: string): string | null {
  try {
    return usableReview(html);
  } catch {
    return null;
  }
}

export function goodreadsWorkKey(bookId: string): string {
  return `${bookId}@${GOODREADS_CACHE_VERSION}`;
}

/**
 * Saves the work ID where the similar-books job looks for it, and the genres and reviews by book ID. Saved ones are
 * replaced only by newer ones, never by none; a page with a problem saves its work ID alone.
 */
export async function saveBookPage(cache: Pick<DiscoverCache, 'get' | 'set' | 'setMany'>, bookId: string, page: GoodreadsBookPage): Promise<void> {
  const { workId, problem } = page;
  if (workId) await cache.set('goodreads-work', GOODREADS_HOST, goodreadsWorkKey(bookId), workId);
  if (problem) return;
  let { genres, reviews } = page;
  if (!genres.length || !reviews.length) {
    const saved = await savedBookPage(cache, bookId);
    if (!genres.length) genres = saved?.genres ?? [];
    if (!reviews.length) reviews = saved?.reviews ?? [];
  }
  await cache.setMany(
    'feel',
    GOODREADS_PAGES,
    new Map<string, unknown>([
      [bookId, { savedAt: Date.now(), genres, reviews } satisfies SavedBookPage],
      [GOODREADS_REVIEW_MARKER_PREFIX + bookId, reviews.length > 0],
    ]),
  );
}

export function savedBookPage(cache: Pick<DiscoverCache, 'get'>, bookId: string): Promise<SavedBookPage | undefined> {
  return cache.get<SavedBookPage>('feel', GOODREADS_PAGES, bookId);
}

export function savedBookPages(cache: Pick<DiscoverCache, 'getMany'>, bookIds: string[]): Promise<Map<string, SavedBookPage>> {
  return cache.getMany<SavedBookPage>('feel', GOODREADS_PAGES, bookIds);
}

/** Which of these books have a saved page, without reading the reviews. */
export async function bookPagesPresent(cache: Pick<DiscoverStoreRepository, 'getManyEmptied'>, bookIds: string[]): Promise<Set<string>> {
  return new Set((await cache.getManyEmptied('feel', GOODREADS_PAGES, bookIds, [['reviews']])).keys());
}
