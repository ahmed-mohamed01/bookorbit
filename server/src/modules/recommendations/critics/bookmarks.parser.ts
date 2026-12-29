import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { storable } from '../feel/reader-reviews';
import { asRecord } from '../providers/discover-source';
import type { CriticPage, CriticVerdict } from './critic-site';
import { loadPage, oneLine, plainValue, rawText, structuredBook, wholeSentences } from './page-text';

const MAX_QUOTES = 6;
const MAX_QUOTE_CHARACTERS = 400;
/** Only the start of a longer one is read. */
const MAX_READ_CHARACTERS = 5_000;
const MAX_NAME_CHARACTERS = 300;
const VERDICTS = new Map<string, CriticVerdict>([
  ['rave', 'positive'],
  ['positive', 'positive'],
  ['mixed', 'mixed'],
  ['pan', 'negative'],
]);
const TRANSLATOR = /\btrans(?:\.|lated\b)/i;
const GENERATION = /^(?:jr|sr|ii|iii|iv)\.?$/i;

export function parseBookMarksPage(html: string): CriticPage | null {
  const $ = loadPage(html);
  const book = structuredBook($);
  const title = plainValue(book?.name, MAX_NAME_CHARACTERS);
  if (!book || !title) return null;
  const overall = oneLine(rawText($('.book_review_stats .stat_total').first())).toLowerCase();
  return {
    title,
    authors: authors(oneLine(rawText($('.book_detail_author').first())) || plainValue(asRecord(book.author)?.name, MAX_NAME_CHARACTERS)),
    isbns: [canonicalIsbn13(plainValue(book.isbn, MAX_NAME_CHARACTERS))].filter((isbn) => isbn !== undefined),
    verdict: VERDICTS.get(overall) ?? null,
    starred: false,
    label: null,
    quote: null,
    quotes: quotes(book.review),
    forAi: [],
    // The page dates the book, not its reviews.
    publishedAt: null,
  };
}

/** The page prints all of them as one name: "One Writer, Another & A Third, Trans. by Somebody". */
function authors(credit: string): string[] {
  const names = storable(credit.slice(0, MAX_NAME_CHARACTERS))
    .split(TRANSLATOR)[0]
    .split(/[,;&]| and /);
  return [...new Set(names.map((name) => name.trim()).filter((name) => name && !GENERATION.test(name)))];
}

function quotes(reviews: unknown): CriticPage['quotes'] {
  const found: CriticPage['quotes'] = [];
  for (const row of Array.isArray(reviews) ? reviews : [reviews]) {
    if (found.length === MAX_QUOTES) break;
    const review = asRecord(row);
    const outlet = plainValue(asRecord(review?.publisher)?.name, MAX_NAME_CHARACTERS);
    const text = shortened(plainValue(review?.reviewBody, MAX_READ_CHARACTERS));
    if (outlet && text) found.push({ outlet, text });
  }
  return found;
}

/** Whole sentences only, with an ellipsis where the rest was cut. Null when not even the first one fits. */
function shortened(text: string): string | null {
  if (text.length <= MAX_QUOTE_CHARACTERS) return text || null;
  let kept = '';
  for (const sentence of wholeSentences(text)) {
    const next = kept ? `${kept} ${sentence}` : sentence;
    if (next.length + 2 > MAX_QUOTE_CHARACTERS) break;
    kept = next;
  }
  if (!/\p{L}/u.test(kept)) return null;
  return /(?:\.\.\.|…)$/.test(kept) ? kept : `${kept} …`;
}
