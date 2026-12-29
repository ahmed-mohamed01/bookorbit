import type { DiscoverCriticReview } from '@bookorbit/types';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import { cleanText } from '../lists/list-book';
import { COMPANION_TITLE_PATTERN } from '../discover.constants';
import { NPR_ORIGIN } from '../lists/list.config';
import { asRecord } from '../providers/discover-source';
import { firstAuthorTokens, type GuardianOpinion } from './opinion-sources';

/** Long enough for any write-up NPR has published (the longest seen is about 1,000 characters). */
const TEXT_LIMIT = 2_000;
const REVIEWER_LIMIT = 4;

/** One staff write-up from NPR's Books We Love, as saved between refreshes. */
export interface NprWriteup {
  year: number;
  id: number;
  text: string;
  reviewers: string[];
}

/** A subtitle that marks a retelling of another book, which would otherwise share that book's key. */
const ADAPTATION_SUBTITLE = /\badaptation\b/i;
/** A subtitle that only says what kind of book it is ("A Memoir", "A Novel"), which a library often leaves out. */
export const GENERIC_SUBTITLE = /^an?\s+(?:\S+\s+)?(?:novel|novella|memoir|story|thriller|mystery|romance)$/i;

/**
 * The key a book is saved and found under: the full title, and the first author's first and last name, so two authors
 * sharing a surname stay apart. The full title keeps two volumes of a series apart ("Dog Man: Grime and Punishment");
 * only a generic subtitle is dropped, as NPR lists "Crying in H Mart: A Memoir" where a library has "Crying in H Mart".
 */
export function nprBookKey(title: string, author: string): string | null {
  const [main = '', ...rest] = title.replace(/\s*[([].*?[)\]]\s*/g, ' ').split(/:\s/);
  const subtitle = rest.join(': ').trim();
  const head = normalizeTitleText(subtitle && !GENERIC_SUBTITLE.test(subtitle) ? `${main} ${subtitle}` : main);
  const name = firstAuthorTokens(author);
  const person = name.length > 1 ? `${name[0]} ${name.at(-1)}` : (name[0] ?? '');
  return head && person ? `${head}|${person}` : null;
}

/** The write-up's text with its paragraphs kept apart by a blank line, and the spaces inside each collapsed. */
function plainParagraphs(html: string): string {
  return htmlToPlainText(html, { preserveLineBreaks: true })
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

function isAdaptation(title: string): boolean {
  const subtitle = title.split(/:\s/).slice(1).join(' ');
  return COMPANION_TITLE_PATTERN.test(subtitle) || ADAPTATION_SUBTITLE.test(subtitle);
}

/** The write-ups in one year's detail file, by book key. Entries without text or a usable title are left out. */
export function parseNprWriteups(file: unknown, year: number): Map<string, NprWriteup> {
  const found = new Map<string, NprWriteup>();
  const entries = Array.isArray(file) ? file : file && typeof file === 'object' ? Object.values(file) : [];
  for (const value of entries) {
    const entry = asRecord(value);
    const id = entry?.id;
    const title = cleanText(entry?.title);
    if (isAdaptation(title)) continue;
    const key = nprBookKey(title, cleanText(entry?.author));
    const text = typeof entry?.text === 'string' ? plainParagraphs(entry.text).slice(0, TEXT_LIMIT) : '';
    if (!key || !text || typeof id !== 'number' || !Number.isInteger(id) || id < 0 || found.has(key)) continue;
    const reviewers = Array.isArray(entry?.reviewers) ? entry.reviewers.map(cleanText).filter(Boolean).slice(0, REVIEWER_LIMIT) : [];
    found.set(key, { year, id, text, reviewers });
  }
  return found;
}

function joinNames(names: string[]): string | null {
  if (names.length <= 1) return names[0] ?? null;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** A write-up as a critic review the clients show, newest list first. */
export function nprOpinion({ year, id, text, reviewers }: NprWriteup): GuardianOpinion {
  const review: DiscoverCriticReview = {
    source: 'npr',
    title: `NPR Books We Love ${year}`,
    url: `${NPR_ORIGIN}/best-books/#year=${year}&book=${id}`,
    byline: joinNames(reviewers),
    stars: null,
    publishedAt: `${year}-12-01T00:00:00.000Z`,
    excerpt: text,
  };
  return { review, excerpt: text };
}
