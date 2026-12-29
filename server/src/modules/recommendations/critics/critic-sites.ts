import { parseBookMarksPage } from './bookmarks.parser';
import { bookMarksPaths, kirkusPaths } from './critic-addresses';
import type { CriticSiteConfig } from './critic-site';
import { parseKirkusPage } from './kirkus.parser';

/** Longer than this, few search engines find a title word for word. */
const LONG_TITLE_CHARACTERS = 60;
const QUOTATION_MARKS = /["“”„‟«»]/g;
const KIRKUS_REVIEW = /^\/book-reviews\/(?!(?:all|bookshelf-button|like-dislike|search)\/)[^/]+\/[^/]+\/?$/;
const BOOK_MARKS_REVIEW = /^\/reviews\/(?!(?:all|page)(?:\/|$))[^/]+\/?$/;

export const CRITIC_SITE_CONFIGS: CriticSiteConfig[] = [
  {
    site: 'kirkus',
    host: 'www.kirkusreviews.com',
    query: (title, author) => searchQuery(title, author, 'kirkusreviews.com/book-reviews'),
    guesses: (title, author) => reviewAddresses('https://www.kirkusreviews.com', kirkusPaths(title, author), KIRKUS_REVIEW),
    isReviewUrl: ({ pathname }) => KIRKUS_REVIEW.test(pathname),
    parse: parseKirkusPage,
  },
  {
    site: 'bookmarks',
    host: 'bookmarks.reviews',
    query: (title, author) => searchQuery(title, author, 'bookmarks.reviews'),
    guesses: (title, author) => reviewAddresses('https://bookmarks.reviews', bookMarksPaths(title, author), BOOK_MARKS_REVIEW),
    isReviewUrl: ({ pathname }) => BOOK_MARKS_REVIEW.test(pathname),
    parse: parseBookMarksPage,
  },
];

function reviewAddresses(origin: string, paths: string[], review: RegExp): string[] {
  return [...new Set(paths)].filter((path) => review.test(path)).map((path) => origin + path);
}

function searchQuery(title: string, author: string, within: string): string {
  const [name, credit] = [title, author].map((text) => text.replace(QUOTATION_MARKS, ' ').replace(/\s+/g, ' ').trim());
  const main = name.length > LONG_TITLE_CHARACTERS ? name.split(/:\s| [-\u2013\u2014] /)[0].trim() || name : name;
  return `"${main}" ${credit} site:${within}`;
}
