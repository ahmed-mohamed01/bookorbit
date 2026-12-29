import { createHash } from 'node:crypto';
import { mainTitlePart, normalizeTitleText } from '../../../common/text-match/title-match';

const OPEN_BRACKETS = '([{';
const CLOSE_BRACKETS = ')]}';
const EDITION_NOTE = /\b(?:edition|tie-in|narrated\s+by)\b/i;
const EDITION_SUFFIX =
  /[:\u2013\u2014-]\s*(?:library|unabridged|abridged|deluxe|special|revised|expanded|collector['’]s|(?:\d+(?:st|nd|rd|th)\s+)?anniversary)\s+edition$/i;
const NON_AUTHOR_CHARACTERS = /[^\p{L}\p{Nd}]+/gu;
const LEADING_ARTICLE = /^(?:a|an|the) /;
const SERIES_SUFFIX = /(?:^| )(?:series|saga|trilogy|duology|cycle|chronicles)$/;
const WORK_KEY_LENGTH = 32;
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ROMAN_NUMBERS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
export const VOLUME_NUMBER = new RegExp(
  `(?:\\b(?:volume|vol|book|part)s?\\.?\\s*#?|#)\\s*(\\d+(?:\\.\\d+)?(?:\\s*[-\\u2013\\u2014]\\s*\\d+)?|${[...NUMBER_WORDS, ...ROMAN_NUMBERS].join('|')})\\b`,
  'gi',
);

export interface WorkRef {
  title: string;
  authors: string[];
}

function removeBracketedParts(title: string, keep?: (part: string) => boolean): string {
  const openings: number[] = [];
  const removals: { start: number; end: number }[] = [];
  for (let index = 0; index < title.length; index++) {
    const char = title[index];
    if (OPEN_BRACKETS.includes(char)) openings.push(index);
    const start = openings.at(-1);
    const close = CLOSE_BRACKETS.indexOf(char);
    if (start === undefined || close === -1 || title[start] !== OPEN_BRACKETS[close]) continue;

    openings.pop();
    const end = index + 1;
    if (keep?.(title.slice(start, end))) continue;
    while (removals.length && removals[removals.length - 1].start > start) removals.pop();
    removals.push({ start, end });
  }

  if (!removals.length) return title;
  let result = '';
  let previous = 0;
  for (const { start, end } of removals) {
    result += `${title.slice(previous, start)} `;
    previous = end;
  }
  return (result + title.slice(previous)).replace(/\s+/g, ' ').trim();
}

export function stripBracketedParts(title: string): string {
  return removeBracketedParts(title).trim() || title;
}

export function shownTitle(title: string): string {
  return removeBracketedParts(title, (part) => !EDITION_NOTE.test(part)) || title;
}

export function authorToken(name: string): string {
  return normalizeTitleText(name).normalize('NFC').replace(NON_AUTHOR_CHARACTERS, '');
}

export function seriesToken(name: string): string {
  return normalizeTitleText(name).replace(LEADING_ARTICLE, '').replace(SERIES_SUFFIX, '');
}

export function workKey(work: WorkRef): string {
  return workHash(work).slice(0, WORK_KEY_LENGTH);
}

/** The key of a work as shown: clients send the shown title back with a dismissal or request, so a pick is keyed the same way. */
export function shownWorkKey(work: WorkRef): string {
  return workKey({ ...work, title: shownTitle(work.title) });
}

export function workHash(work: WorkRef): string {
  const { full: title, volume } = workTitleParts(work.title);
  const author = authorToken(work.authors[0] ?? '');
  return createHash('sha256')
    .update(JSON.stringify(volume ? [title, author, volume] : [title, author]))
    .digest('hex');
}

function titleToken(title: string): string {
  return normalizeTitleText(title).replace(LEADING_ARTICLE, '');
}

export function volumeNumber(text: string): string {
  const name = text.toLowerCase();
  const position = Math.max(NUMBER_WORDS.indexOf(name), ROMAN_NUMBERS.indexOf(name));
  if (position !== -1) return String(position + 1);
  return name
    .split(/\s*[-\u2013\u2014]\s*/)
    .map(Number)
    .join('-');
}

/** The volume, book and part numbers in brackets, which tell two books of one title apart. */
function bracketedVolume(title: string): string {
  const numbers = new Set<string>();
  removeBracketedParts(title, (part) => {
    for (const [, number] of part.matchAll(VOLUME_NUMBER)) numbers.add(volumeNumber(number));
    return true;
  });
  return [...numbers].join(' ');
}

export function workTitleParts(title: string): { full: string; main: string; bare: boolean; volume: string } {
  const bracketless = stripBracketedParts(title);
  const stripped = bracketless.replace(EDITION_SUFFIX, '').trim() || bracketless;
  const main = mainTitlePart(stripped);
  return { full: titleToken(stripped), main: titleToken(main), bare: stripped === main, volume: bracketedVolume(title) };
}

export function sameWork(a: WorkRef, b: WorkRef): boolean {
  const left = workTitleParts(a.title);
  const right = workTitleParts(b.title);
  if (!left.full || !right.full) return false;
  if (left.volume && right.volume && left.volume !== right.volume) return false;
  if (left.full !== right.full && !(left.bare && left.full === right.main) && !(right.bare && right.full === left.main)) return false;
  const authors = new Set(a.authors.map(authorToken).filter(Boolean));
  return b.authors.some((author) => authors.has(authorToken(author)));
}
