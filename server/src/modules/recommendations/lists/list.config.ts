import { registerAs } from '@nestjs/config';

import type { ListLane } from './list-book';

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

export const LIST_TIMEOUT_MS = 30 * SECOND_MS;
export const LIST_USER_AGENT = 'BookOrbit';

export const NPR_ORIGIN = 'https://apps.npr.org';
export const NPR_FIRST_YEAR = 2013;
export const NPR_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const NPR_REQUEST_SPACING_MS = 2 * SECOND_MS;
export const NPR_MIN_BOOKS = 5;
/** A year's detail file, with every staff write-up, is about 650 KB. */
export const NPR_DETAIL_MAX_BYTES = 4 * 1024 * 1024;

export const GOODREADS_ORIGIN = 'https://www.goodreads.com';
export const GOODREADS_PAGE_MAX_CHARACTERS = 4 * 1024 * 1024;
// Goodreads challenged a few requests 5 s apart from one server, so a minute apart: about an hour to fill 30 books once.
export const GOODREADS_REQUEST_SPACING_MS = 60 * SECOND_MS;
export const GOODREADS_REQUESTS_PER_DAY = 150;
export const GOODREADS_BUDGET_WINDOW_MS = DAY_MS;
export const GOODREADS_STOP_MS = DAY_MS;
// The first Choice year Goodreads still serves; 2009 and 2010 answer 404.
export const GOODREADS_CHOICE_FIRST_YEAR = 2011;
/** Category pages are named readers-favorite-<slug> from this year on, best-<oldSlug> before it. */
export const CHOICE_RENAMED_YEAR = 2024;
export const CHOICE_MIN_BOOKS = 10;
export const SHELF_MIN_BOOKS = 10;

export const GUARDIAN_API_ORIGIN = 'https://content.guardianapis.com';
export const GUARDIAN_SITE_ORIGIN = 'https://www.theguardian.com';
export const GUARDIAN_QUERY = '"best recent science fiction" OR "of the best"';
export const GUARDIAN_PAGE_SIZE = 50;
export const GUARDIAN_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;
export const GUARDIAN_MIN_BOOKS = 3;
export const GUARDIAN_YEARS = 20;

export const HARDCOVER_SITE_ORIGIN = 'https://hardcover.app';
/** Books Hardcover readers finished most this month, in its own ranked order. */
export const HARDCOVER_TRENDING_BOOKS = 40;
export const HARDCOVER_MIN_BOOKS = 10;
/** Trending is two requests and changes slowly, so the cost is a few requests a week. */
export const HARDCOVER_TRENDING_INTERVAL_MS = 3 * DAY_MS;
/** The trending list is hidden once this old: its refreshes kept failing, or Hardcover was turned off. */
export const HARDCOVER_STALE_MS = 30 * DAY_MS;

/** Past years rarely change, so they are asked for once a quarter. */
export const PAST_LIST_INTERVAL_MS = 90 * DAY_MS;
/** "For you" keeps reading only the recent lists, however far back they are stored. */
export const RANKING_NPR_YEARS = 5;
export const RANKING_CHOICE_YEARS = 3;

export interface ChoiceCategory {
  id: string;
  /** As the page's own title names it. */
  name: string;
  slug: string;
  /** The slug before CHOICE_RENAMED_YEAR, when it differs. */
  oldSlug?: string;
  lane: ListLane;
}

export const CHOICE_CATEGORIES = [
  { id: 'fantasy', name: 'Fantasy', slug: 'fantasy-books', lane: 'fantasy' },
  { id: 'science_fiction', name: 'Science Fiction', slug: 'science-fiction-books', lane: 'science_fiction' },
  { id: 'nonfiction', name: 'Nonfiction', slug: 'nonfiction-books', lane: 'nonfiction' },
  { id: 'history', name: 'History & Biography', slug: 'history-bio-books', oldSlug: 'history-biography-books', lane: 'nonfiction' },
] as const satisfies readonly ChoiceCategory[];

export interface GoodreadsShelf {
  tag: string;
  title: string;
  lane: ListLane;
}

export const GOODREADS_SHELVES = [
  { tag: 'litrpg', title: 'LitRPG', lane: 'litrpg' },
  { tag: 'progression-fantasy', title: 'Progression fantasy', lane: 'litrpg' },
] as const satisfies readonly GoodreadsShelf[];

function monthlyRedditReads(value: string | undefined): number {
  const input = value?.trim() ?? '';
  const reads = Number(input);
  return /^[0-9]+$/.test(input) && reads > 0 && reads <= 2_147_483_647 ? reads : 1000;
}

export const discoverListsConfig = registerAs('discoverLists', () => ({
  tierListsPath: process.env.TIER_LISTS_PATH?.trim() || null,
  guardianApiKey: process.env.GUARDIAN_API_KEY?.trim() || null,
  redditApisKey: process.env.REDDITAPIS_KEY?.trim() || null,
  redditMonthlyReads: monthlyRedditReads(process.env.REDDITAPIS_MONTHLY_READS),
}));

export const LIST_DAY_MS = DAY_MS;
export const LIST_REFRESH_LEASE_MS = 10 * 60 * SECOND_MS;
