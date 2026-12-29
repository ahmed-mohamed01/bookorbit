import { containsWord, normalizeTitleText } from '../../../common/text-match/title-match';
import { COMPANION_TITLE_PATTERN, EXCLUDED_PICK_TITLE_PATTERN } from '../discover.constants';
import { GENERIC_SUBTITLE } from '../opinions/npr-writeups';
import { firstAuthorTokens } from '../opinions/opinion-sources';
import { seriesToken, VOLUME_NUMBER, volumeNumber, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import type { WebResult } from '../web/web-search.client';
import type { CriticPage, CriticSiteConfig } from './critic-site';

/** Splits a result's title and keeps what it was split at. */
const SEPARATOR = /(\s+[|·»\u2013\u2014-]\s+)/;
const SITE_NAME = /^(?:(?:the )?kirkus(?: book)?(?: reviews?)?|book ?marks(?: reviews?)?|lit(?:erary)? ?hub|(?:book )?reviews?)$/i;
const REVIEWS_OF = /^(?:(?:book ?marks|kirkus|book) )*reviews? (?:of|for)\s+/i;
const AUTHOR_CREDIT = /^(.+)\s+by\s+(.+)$/i;

/** Says what kind of book a volume is of, not which series. */
const FORMAT_WORDS = /\b(?:novels?|manga|comics?|editions?|hardcover|paperback|omnibus|collection)\b/i;
const NAME_AFTER_VOLUME = /^\s+(?:of|in)\s+(?!\d)([^()[\]{}]+)/i;

/** The search result chosen for a book, with what its page is judged by. */
export interface ReviewResult {
  url: string;
  /** The result's title and snippet, normalized. */
  words: string;
  /** No other title that differs only in its subtitle was among the results. */
  alone: boolean;
}

/** Whether a review page is about this book: an author's surname and the title agree, as far as the search result bears it out. */
export function sameCriticBook(page: CriticPage, book: WorkRef, result: ReviewResult): boolean {
  if (!shareSurname(page.authors, book.authors)) return false;
  const match = titleMatch(page.title, book.title, result.words);
  return match === 'whole' || (match === 'loose' && result.alone);
}

/**
 * Whether the page at a guessed address is about this book. No search result bears it out, so only its own words count.
 * A series' plain address has the first volume, so a later one must be stated on the page too.
 */
export function sameGuessedBook(page: CriticPage, book: WorkRef): boolean {
  const stated = new Set([...page.title.matchAll(VOLUME_NUMBER)].map(([, number]) => volumeNumber(number)));
  if (ownVolumes(book.title).some((volume) => volume !== '1' && !stated.has(volume))) return false;
  return sameCriticBook(page, book, { url: '', words: normalizeTitleText(page.title), alone: true });
}

/** The review page of this site whose title is the book's; failing that, one that differs only in a subtitle, when nothing else could be meant. */
export function reviewResultFor(results: WebResult[], site: CriticSiteConfig, book: WorkRef): ReviewResult | null {
  const found = results.flatMap(({ url: raw, title, snippet = '' }) => {
    const url = siteReviewUrl(raw, site);
    return url ? [{ url, title, name: bookTitle(title, book.authors), snippet: normalizeTitleText(snippet) }] : [];
  });
  const own = titleParts(book.title);
  // One page can come back twice, under its bare address and with a query, and with its title cut in one of them.
  const alone = ({ url, name }: (typeof found)[number]) =>
    found.every(
      (other) => other.url.href === url.href || titleParts(other.name).main !== own.main || titleIdentity(other.name) === titleIdentity(name),
    );
  const chosen = ({ url, title, snippet }: (typeof found)[number], isAlone: boolean): ReviewResult => ({
    url: url.href,
    words: `${normalizeTitleText(title)} ${snippet}`,
    alone: isAlone,
  });

  const isNamed = ({ url, title, snippet }: (typeof found)[number]) => namesAuthor(`${title} ${snippet} ${url.pathname}`, book.authors);
  const wholes = found.filter(
    ({ title, name }) => !anotherKind(title, book.title) && [title, name].some((text) => titleMatch(text, book.title) === 'whole'),
  );
  const whole = wholes.find(isNamed) ?? wholes[0];
  // The result gave the book's own subtitle, so a page that leaves it out is still the one.
  if (whole) return chosen(whole, !own.bare || alone(whole));
  const loose = found.find(
    (result) => !anotherKind(result.title, book.title) && titleMatch(result.name, book.title, result.snippet) === 'loose' && isNamed(result),
  );
  return loose && alone(loose) ? chosen(loose, true) : null;
}

/** Without its query and fragment: a search result can carry advert parameters. */
export function siteReviewUrl(raw: string, site: CriticSiteConfig): URL | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol === 'http:') url.protocol = 'https:';
  url.search = '';
  url.hash = '';
  return url.protocol === 'https:' && bareHost(url.hostname) === bareHost(site.host) && site.isReviewUrl(url) ? url : null;
}

/** The review page at a guessed address, or null when the site answered from another one. Its "www." and last slash may differ. */
export function guessedReviewUrl(raw: string, guess: string, site: CriticSiteConfig): URL | null {
  const [url, asked] = [siteReviewUrl(raw, site), siteReviewUrl(guess, site)];
  const path = (address: URL) => address.pathname.replace(/\/$/, '');
  return url && asked && path(url) === path(asked) ? url : null;
}

/** Any page of the site, a review or not. */
export function isOnSite(raw: string, site: CriticSiteConfig): boolean {
  return URL.canParse(raw) && bareHost(new URL(raw).hostname) === bareHost(site.host);
}

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/**
 * A missing subtitle may be another book. One only the critic has must follow a colon, and one only the library has must
 * be in `words`, what the search result said.
 */
function titleMatch(critic: string, own: string, words = ''): 'whole' | 'loose' | null {
  if (anotherKind(critic, own)) return null;
  const left = titleParts(critic);
  const right = titleParts(own);
  if (!left.full || !right.full || (left.volume && right.volume && left.volume !== right.volume)) return null;
  if (left.full === right.full) return 'whole';
  if (left.bare && left.full === right.main) return containsWord(words, right.full.slice(right.main.length).trim()) ? 'loose' : null;
  return right.bare && titleParts(critic.split(':')[0]).full === right.full ? 'loose' : null;
}

/**
 * The volumes a title gives itself, as in "Name (Vol. 2)". In "Title (Series Book 8)" the number belongs to a
 * series of another name. Where the title does not show whose it is, it counts as the title's own.
 */
function ownVolumes(title: string): string[] {
  const { full } = titleParts(title);
  const own = seriesToken(full) || full;
  return [...title.matchAll(VOLUME_NUMBER)].flatMap(({ 0: words, 1: number, index }) => {
    const before = title.slice(0, index);
    const [, bracketed = ''] = /[([{]([^()[\]{}]*)$/.exec(before) ?? [];
    const [, after = ''] = NAME_AFTER_VOLUME.exec(title.slice(index + words.length)) ?? [];
    const name = bracketed.trim() || (/[([{]\s*$/.test(before) ? after : '');
    const series = FORMAT_WORDS.test(name) ? '' : seriesToken(name);
    return series && !containsWord(series, own) ? [] : [volumeNumber(number)];
  });
}

/** A label such as "A Novel" is no subtitle. One that names another kind of book, such as "A Graphic Novel", still is. */
function titleParts(title: string): ReturnType<typeof workTitleParts> {
  const parts = workTitleParts(title);
  const subtitle = parts.full.slice(parts.main.length).trim();
  if (parts.bare || !GENERIC_SUBTITLE.test(subtitle) || COMPANION_TITLE_PATTERN.test(subtitle)) return parts;
  return { ...parts, full: parts.main, bare: true };
}

function titleIdentity(title: string): string {
  const { full, volume } = titleParts(title);
  return `${full}|${volume}`;
}

/** One is a collection or a companion such as a study guide, and the other is not. */
function anotherKind(a: string, b: string): boolean {
  return [EXCLUDED_PICK_TITLE_PATTERN, COMPANION_TITLE_PATTERN].some((pattern) => pattern.test(a) !== pattern.test(b));
}

/** A result's title without the site's name, "reviews of" and the author that sites put around a book's title. */
function bookTitle(title: string, authors: string[]): string {
  const names = new Set(authors.map(normalizeTitleText));
  const isAround = (part: string) => SITE_NAME.test(part.trim()) || names.has(normalizeTitleText(part));
  const parts = title.trim().split(SEPARATOR);
  while (parts.length > 1 && isAround(parts.at(-1)!)) parts.splice(-2);
  while (parts.length > 1 && isAround(parts[0])) parts.splice(0, 2);
  const text = parts.join('').replace(REVIEWS_OF, '');
  const [, name, credit] = AUTHOR_CREDIT.exec(text) ?? [];
  return name && credit && shareSurname([credit], authors) ? name : text;
}

function namesAuthor(text: string, authors: string[]): boolean {
  const words = normalizeTitleText(text);
  return authors.some((author) => containsWord(words, surname(author)));
}

function surname(author: string): string {
  return firstAuthorTokens(author).at(-1) ?? '';
}

function shareSurname(a: string[], b: string[]): boolean {
  const names = new Set(a.map(surname).filter(Boolean));
  return b.some((author) => names.has(surname(author)));
}
