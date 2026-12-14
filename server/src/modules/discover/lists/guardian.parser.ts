import { load } from 'cheerio';

import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { asRecord } from '../providers/discover-source';
import { readGuardianHeading } from './guardian-heading';
import type { GuardianHeading } from './guardian-heading';
import { ENDS_WITH_ROLE, parseAuthors } from './list-authors';
import { cleanText, uniqueBooks } from './list-book';
import type { ListBook, ListLane, ParsedList } from './list-book';
import { GUARDIAN_MIN_BOOKS, GUARDIAN_SITE_ORIGIN } from './list.config';

const ARTICLE_ID = /^books\/[\w/-]+$/;
const ROUNDUP_TITLE = /^the best recent ((?:science fiction|sci-fi)\b.*)$/i;
const BEST_OF_TITLE = /^(?:\w+ of )?the best (.+?)(?: books)? of (20\d\d)(?:\s+[-\u2013\u2014]\s.*)?$/i;
const SUBTITLE = /\s+[-\u2013\u2014]\s.*$/;

const SPECULATIVE_SUBJECTS = new Set(['science fiction', 'sci-fi', 'fantasy', 'horror', 'speculative fiction']);
const NONFICTION_SUBJECTS = new Set([
  ...['nonfiction', 'non-fiction', 'history', 'politics', 'biography', 'biographies', 'autobiography', 'autobiographies', 'memoir', 'memoirs'],
  ...['science', 'nature', 'environment', 'ideas', 'philosophy', 'psychology', 'economics', 'business'],
  ...['technology', 'health', 'society', 'current affairs', 'travel', 'essays'],
]);

const PUBLISHER = /\s*\([^()]+\)$/;
const PRICED_PUBLISHER = /\s*\([^()]+,\s*[£$€]\s*\d+(?:\.\d{2})?\)$/;
const BYLINE = /(?:(?:,\s*|\s)(edited)\s+)?by\s*(?=\p{Lu})/gu;
const NAME = /^\p{Lu}[^\d:!?]*$/u;
const MAX_NAME_WORDS = 6;

interface ListArticle {
  lane: ListLane | null;
  year: number | null;
}

/** Undefined for a subject outside this page, null for one that covers more than one lane. */
function subjectLane(subject: string): ListLane | null | undefined {
  const parts = subject
    .toLowerCase()
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/)
    .map((part) => part.replace(/ (?:books|writing)$/, ''));
  if (parts.every((part) => NONFICTION_SUBJECTS.has(part))) return 'nonfiction';
  if (!parts.every((part) => SPECULATIVE_SUBJECTS.has(part))) return undefined;
  if (parts.every((part) => part === 'science fiction' || part === 'sci-fi')) return 'science_fiction';
  return parts.every((part) => part === 'fantasy') ? 'fantasy' : null;
}

function classify(title: string): ListArticle | null {
  const roundup = ROUNDUP_TITLE.exec(title.replace(SUBTITLE, ''));
  if (roundup) return subjectLane(roundup[1]) === undefined ? null : { lane: null, year: null };
  const best = BEST_OF_TITLE.exec(title);
  const lane = best ? subjectLane(best[1]) : undefined;
  return best && lane !== undefined ? { lane, year: Number(best[2]) } : null;
}

function textKey(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function trimTitle(text: string): string {
  return text
    .trim()
    .replace(/\s+by$/, '')
    .replace(/[\s,]+$/, '');
}

/**
 * Finds the "by" that ends the title. A title may hold one of its own, so the linked text, which is
 * the title alone, decides where there is one; a heading that disagrees with its link is not read.
 */
function splitByline(heading: string, linkedText: string): { title: string; credit: string } | null {
  const linked = textKey(trimTitle(linkedText));
  const bylines = [...heading.matchAll(BYLINE)]
    .map((match) => ({
      title: trimTitle(heading.slice(0, match.index)),
      credit: heading.slice(match.index + match[0].length),
      edited: !!match[1],
      spaced: /^[\s,]/.test(match[0]) || /\s$/.test(heading.slice(0, match.index)),
      otherRole: ENDS_WITH_ROLE.test(heading.slice(0, match.index)),
    }))
    .filter(({ title, otherRole }) => title && !otherRole);

  const exact = linked ? bylines.find(({ title }) => textKey(title) === linked) : undefined;
  if (exact) return exact;
  const spaced = bylines.filter((byline) => byline.spaced);
  const byline = spaced.filter(({ edited }) => !edited).at(-1) ?? spaced.at(-1);
  if (!byline) return null;
  const agrees = !linked || textKey(byline.title).includes(linked) || linked.startsWith(textKey(heading));
  return agrees ? byline : null;
}

/** The shop link ends in the ISBN, and is used only where its words are the title's. */
function linkedIsbn(hrefs: string[], title: string): string | undefined {
  const key = textKey(title).replace(/\p{M}/gu, '');
  for (const href of hrefs) {
    const match = /^https:\/\/(?:www\.)?guardianbookshop\.com\/([\w-]+)-(\d{13})(?:[/?#]|$)/.exec(href);
    if (match && key.startsWith(textKey(match[1]))) return canonicalIsbn13(match[2]);
  }
  return undefined;
}

function readBook(heading: GuardianHeading, publisher: RegExp): ListBook[] {
  const bold = cleanText(heading.bold);
  const credit = cleanText(heading.credit);
  const parts = publisher.test(bold)
    ? splitByline(bold.replace(publisher, ''), cleanText(heading.linked))
    : publisher.test(credit)
      ? { title: bold, credit: credit.replace(publisher, '') }
      : null;
  if (!parts?.title) return [];
  const authors = parseAuthors(parts.credit);
  if (!authors.length || !authors.every((name) => NAME.test(name) && name.split(' ').length <= MAX_NAME_WORDS)) return [];
  const isbn13 = linkedIsbn(heading.hrefs, parts.title);
  return [{ title: parts.title, authors, seriesName: null, seriesIndex: null, ...(isbn13 ? { isbn13 } : {}) }];
}

function parseArticle(value: unknown): ParsedList | null {
  const article = asRecord(value);
  const id = cleanText(article?.id);
  const title = cleanText(article?.webTitle);
  const published = Date.parse(cleanText(article?.webPublicationDate));
  const body = asRecord(article?.fields)?.body;
  const kind = classify(title);
  if (!kind || !ARTICLE_ID.test(id) || Number.isNaN(published) || typeof body !== 'string') return null;

  const $ = load(body, undefined, false);
  const publisher = kind.year === null ? PRICED_PUBLISHER : PUBLISHER;
  const books = uniqueBooks(
    $('p')
      .toArray()
      .flatMap((paragraph) => readBook(readGuardianHeading(paragraph), publisher)),
  );
  if (books.length < GUARDIAN_MIN_BOOKS) return null;

  return {
    listId: `guardian:${id}`,
    source: 'guardian',
    title: `The Guardian: ${title.replace(SUBTITLE, '')}`,
    lane: kind.lane,
    year: kind.year,
    publishedAt: new Date(published).toISOString(),
    url: `${GUARDIAN_SITE_ORIGIN}/${id}`,
    books,
  };
}

/**
 * The book lists among the Guardian's search results, newest first. Null when the answer is not a
 * search result; empty when it is one that holds no list. Nothing of an article's text is kept.
 */
export function parseGuardianLists(body: unknown): ParsedList[] | null {
  const results = asRecord(asRecord(body)?.response)?.results;
  if (!Array.isArray(results)) return null;
  const lists = new Map(results.flatMap((result) => parseArticle(result) ?? []).map((list) => [list.listId, list]));
  return [...lists.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.listId.localeCompare(b.listId));
}
