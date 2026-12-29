import { load, type CheerioAPI } from 'cheerio';

import { storable } from '../feel/reader-reviews';
import { asRecord } from '../providers/discover-source';
import { guardHtml } from '../web/web-page.text';

export type PageNodes = ReturnType<ReturnType<CheerioAPI>['contents']>;

const HIDDEN = 'script,style,noscript,template';
const BLOCKS = 'blockquote,div,li,p';
/** One match per run of marks, so a long run is read once. */
const SENTENCE_MARKS = /[.!?…]+["'”’)\]]*/g;
/** A full stop after one of these, or after an initial, ends no sentence. */
const SHORTENED = /(?:^|[\s("'“‘.-])(?:\p{Lu}|Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|Gen|Sen|Rep|Gov|Col|Lt|Sgt|Capt|Rev|Vol|No|vs)$/u;
const SHORTENED_CHARACTERS = 6;
const GOES_ON = /^ ["'“‘([]*\p{Ll}/u;

/** Throws `PageComplexityError` for a page built to be slow to read. */
export function loadPage(html: string): CheerioAPI {
  guardHtml(html);
  return load(html);
}

/** The book in the page's schema.org data. */
export function structuredBook($: CheerioAPI): Record<string, unknown> | null {
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    const data = parsedJson($(script).text());
    const graph = asRecord(data)?.['@graph'];
    const book = [data, ...(Array.isArray(data) ? data : []), ...(Array.isArray(graph) ? graph : [])]
      .map(asRecord)
      .find((entry) => entry?.['@type'] === 'Book');
    if (book) return book;
  }
  return null;
}

/** An element's text, with a line break where the page has one. */
export function rawText(element: PageNodes): string {
  const copy = element.clone();
  copy.find(HIDDEN).remove();
  copy.find('br').replaceWith('\n');
  copy.find(BLOCKS).before(' ').after(' ');
  return storable(copy.text());
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** A value of the page's data as plain text, cut before it is parsed. */
export function plainValue(value: unknown, length: number): string {
  if (typeof value !== 'string') return '';
  return oneLine(rawText(load(value.slice(0, length), undefined, false).root()));
}

/** The whole sentences of one line of text. An end without a mark is left out. */
export function wholeSentences(text: string): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const { 0: marks, index } of text.matchAll(SENTENCE_MARKS)) {
    const end = index + marks.length;
    if (end < text.length && text[end] !== ' ') continue;
    if (GOES_ON.test(text.slice(end, end + 5))) continue;
    if (marks === '.' && end < text.length && SHORTENED.test(text.slice(Math.max(0, index - SHORTENED_CHARACTERS), index))) continue;
    sentences.push(text.slice(from, end).trim());
    from = end;
  }
  return sentences;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
