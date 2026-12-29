import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { storable } from '../feel/reader-reviews';
import { asRecord } from '../providers/discover-source';
import type { CriticPage } from './critic-site';
import { loadPage, oneLine, plainValue, rawText, structuredBook, wholeSentences, type PageNodes } from './page-text';

/** What Kirkus lets a publisher quote. */
const QUOTED_SHARE = 0.35;
const MAX_NAME_CHARACTERS = 300;
const MAX_AUTHORS = 10;
const MAX_LABEL_CHARACTERS = 30;
const MAX_CLOSING_CHARACTERS = 400;
const INLINE = 'a,b,em,i,span,strong';
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PAGE_DATE = /^([a-z]{3})[a-z]{0,6}\.? (\d{1,2}), (\d{4})$/i;

export function parseKirkusPage(html: string): CriticPage | null {
  const $ = loadPage(html);
  const book = structuredBook($);
  const path = pathOf(book?.url);
  // The page goes on with other books' reviews, laid out the same way.
  const review = $('.single-review')
    .filter((_, element) => $(element).attr('data-title-url') === path)
    .first();
  const content = review.find('.book-content').first();
  const title = nameOf(review.find('h1.article-title').first());
  if (!book || !path || !content.length || !title) return null;

  const subtitle = nameOf(review.find('.book-subtitle').first());
  const cover = review.find('.cover-container').filter((_, element) =>
    $(element)
      .children('a')
      .toArray()
      .some((link) => $(link).attr('href') === path),
  );
  const { paragraphs, closing } = reviewText(content);
  const forAi = excerpt(paragraphs, closing);
  return {
    title: subtitle ? `${title}: ${subtitle}` : title,
    authors: authors(review.find('.article-author').first(), book.author),
    isbns: [canonicalIsbn13(plainValue(book.isbn, MAX_NAME_CHARACTERS))].filter((isbn) => isbn !== undefined),
    verdict: null,
    starred: cover.first().hasClass('kirkus-star'),
    label: verdictLabel(review),
    // One too long for the share is not saved at all.
    quote: forAi[0] === closing ? closing : null,
    quotes: [],
    forAi,
    publishedAt: reviewDate(review),
  };
}

function pathOf(url: unknown): string | null {
  return typeof url === 'string' && URL.canParse(url) ? new URL(url).pathname : null;
}

function nameOf(element: PageNodes): string {
  return storable(oneLine(rawText(element)).slice(0, MAX_NAME_CHARACTERS));
}

/** Everyone linked before the first semicolon; illustrators and translators come after it. */
function authors(credit: PageNodes, structured: unknown): string[] {
  const names: string[] = [];
  const parts = credit.contents();
  for (const [index, node] of parts.toArray().entries()) {
    if (names.length === MAX_AUTHORS || (node.nodeType === TEXT_NODE && parts.eq(index).text().includes(';'))) break;
    if (parts.eq(index).is('a')) names.push(nameOf(parts.eq(index)));
  }
  const listed = Array.isArray(structured) ? structured.slice(0, MAX_AUTHORS) : [structured];
  const found = names.some(Boolean) ? names : listed.map((author) => plainValue(asRecord(author)?.name, MAX_NAME_CHARACTERS));
  return [...new Set(found.filter(Boolean))];
}

function verdictLabel(review: PageNodes): string | null {
  const label = oneLine(rawText(review.find('.metacritic-verdict').first().parent().find('.count').first()));
  return label && label.length <= MAX_LABEL_CHARACTERS ? label : null;
}

/** The closing line stands after the last paragraph, or on a line of its own at that paragraph's end. */
function reviewText(content: PageNodes): { paragraphs: string[]; closing: string | null } {
  const blocks = content.children('p');
  if (!blocks.length) return { paragraphs: [oneLine(rawText(content))].filter(Boolean), closing: null };
  const texts = blocks.toArray().map((_, index) => rawText(blocks.eq(index)).trim());
  const nodes = content.contents();
  const after = nodes.slice(nodes.index(blocks.last()) + 1);
  const isText = after.toArray().every(({ nodeType }, index) => nodeType === TEXT_NODE || nodeType === COMMENT_NODE || after.eq(index).is(INLINE));
  let closing = isText ? closingLine(rawText(after)) : null;
  if (!closing && !oneLine(rawText(after))) {
    const [before, line, ...more] = texts.at(-1)!.split('\n');
    // More breaks than one are how the page's text was wrapped.
    if (line !== undefined && !more.length && wholeSentences(oneLine(before)).join(' ') === oneLine(before)) {
      closing = closingLine(line);
      if (closing) texts.splice(-1, 1, before);
    }
  }
  return { paragraphs: texts.map(oneLine).filter(Boolean), closing };
}

function closingLine(raw: string): string | null {
  const text = oneLine(raw);
  return text && text.length <= MAX_CLOSING_CHARACTERS && wholeSentences(text).join(' ') === text ? text : null;
}

/** The closing line, then the review from its start: Kirkus opens with its judgement and tells the plot after it. */
function excerpt(paragraphs: string[], closing: string | null): string[] {
  let left = Math.floor([...paragraphs, ...(closing ? [closing] : [])].join(' ').length * QUOTED_SHARE);
  const kept: string[] = [];
  const keep = (sentence: string) => {
    // One more for the line break they are joined with.
    if (sentence.length + 1 > left) return false;
    left -= sentence.length + 1;
    kept.push(sentence);
    return true;
  };
  if (closing) keep(closing);
  paragraphs.flatMap(wholeSentences).every(keep);
  return kept;
}

/** An old review went online years after its issue, and a new one weeks before it, so the earlier date is the review's. */
function reviewDate(review: PageNodes): string | null {
  const labels = review.find('.content-row b');
  const dates = labels.toArray().flatMap((_, index) => {
    const label = labels.eq(index);
    if (!/^(?:Review Posted Online|Kirkus Reviews Issue):$/.test(oneLine(label.text()))) return [];
    return isoDate(oneLine(label.parent().text()).split(': ').at(-1)!) ?? [];
  });
  return dates.sort()[0] ?? null;
}

function isoDate(text: string): string | null {
  const [, name, day, year] = PAGE_DATE.exec(text) ?? [];
  const month = MONTHS.indexOf(name?.toLowerCase());
  if (month < 0) return null;
  const date = new Date(Date.UTC(Number(year), month, Number(day)));
  return date.getUTCDate() === Number(day) ? date.toISOString() : null;
}
