import * as cheerio from 'cheerio';

/** Collider's own page of its newest book articles, twenty to a page, newest first. */
const BOOKS_PAGE = 'https://collider.com/tag/books/';
const HOST = 'collider.com';

/** Articles read per run. Collider posts about five book lists a day, so this keeps up and works back through older ones. */
export const COLLIDER_ARTICLES_PER_RUN = 8;
/** How far back older lists are looked for. */
export const COLLIDER_LAST_PAGE = 10;
/** Runs in a row that Collider refused before it is left alone. */
export const COLLIDER_REFUSALS_BEFORE_STOP = 3;
/** Runs an article that could not be read is tried again before it is let go. */
export const COLLIDER_ARTICLE_TRIES = 3;
/** It posts far more lists than any other site, so Latest and the reader's picks take only its newest. */
export const COLLIDER_LISTS_IN_LATEST = 12;
export const COLLIDER_LISTS_SHOWN = 40;

export interface ColliderArticle {
  url: string;
  title: string;
}

export function colliderPage(page: number): string {
  return page > 1 ? `${BOOKS_PAGE}${page}/` : BOOKS_PAGE;
}

export function isColliderUrl(url: string): boolean {
  return URL.canParse(url) && new URL(url).hostname.replace(/^www\./, '') === HOST;
}

const BOOKS = /\b(?:(?:audio)?books?|novels?|trilogies)\b/i;
/** Named before the books, these are what the list is of: "8 Forgotten Movies Based on Books". */
const SCREEN = /\b(?:movies?|films?|shows?|tv|miniseries|episodes?|actors?)\b/i;
const FEWEST = 4;
const MOST = 60;

/** Whether a headline counts out several books. Reading an article costs an AI call, so news and essays are passed over. */
export function isBookList(title: string): boolean {
  const books = BOOKS.exec(title);
  if (!books || SCREEN.test(title.slice(0, books.index))) return false;
  const count = Number(/(?<![\d-])\d{1,2}(?![\d-]|\s+(?:years?|months?|weeks?|days?)\b)/i.exec(title.slice(0, books.index))?.[0]);
  return count >= FEWEST && count <= MOST;
}

/** The book lists a page of Collider's articles links to, or null when the page has no articles, as after a redesign. */
export function colliderArticles(html: string): ColliderArticle[] | null {
  const $ = cheerio.load(html);
  const found = new Map<string, string>();
  $('.display-card-title a[href]').each((_, element) => {
    const href = $(element).attr('href') ?? '';
    if (!URL.canParse(href, BOOKS_PAGE)) return;
    const url = new URL(href, BOOKS_PAGE);
    const title = ($(element).attr('title') || $(element).text()).replace(/\s+/g, ' ').trim();
    if (url.protocol === 'https:' && isColliderUrl(url.href) && title) found.set(url.href, title);
  });
  return found.size ? [...found].flatMap(([url, title]) => (isBookList(title) ? [{ url, title }] : [])) : null;
}
