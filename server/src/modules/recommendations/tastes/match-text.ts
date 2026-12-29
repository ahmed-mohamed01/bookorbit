import { createHash } from 'node:crypto';

import type { BookRecord } from '../pipeline/book-record';

const HIDDEN_NAME = 'this book';
const MIN_NAME_CHARACTERS = 3;
const ABOUT_TAGS = 20;

export interface MatchTexts {
  appeal: string[];
  putOffs: string[];
  about: string;
}

/** The names a book's own texts may call it by: its title, the title before a colon or bracket, and its series. */
export function matchNames(title: string, seriesName?: string | null): string[] {
  const names = [title, shortTitle(title), seriesName ?? ''].map((name) => name.trim());
  return [...new Set(names.filter((name) => name.length >= MIN_NAME_CHARACTERS))];
}

/** The title before a colon or bracket, unless that leaves next to nothing. */
export function shortTitle(title: string): string {
  const short = title.split(/[:([{]/)[0].trim();
  return short.length >= MIN_NAME_CHARACTERS ? short : title.trim();
}

/** The texts sent to the matching model. The book's own names are hidden, or books would match by name. */
export function matchTexts(record: BookRecord, names: readonly string[]): MatchTexts {
  const pattern = namePattern(names);
  const hide = (text: string) => (pattern ? text.replace(pattern, HIDDEN_NAME) : text);
  const { about, subgenres, tags } = record;
  const list = (label: string, values: string[]) => (values.length ? ` ${label}: ${values.join(', ')}.` : '');
  return {
    appeal: record.appeal.map(({ text }) => hide(text)),
    putOffs: record.putOffs.map(({ text }) => hide(text)),
    about: hide(`${about}${list('Subgenres', subgenres)}${list('Tags', tags.slice(0, ABOUT_TAGS))}`),
  };
}

/** Of what the record says, whatever names are hidden in it, so readers whose libraries name a series apart share one row. */
export function recordHash(record: BookRecord): string {
  return textsHash(matchTexts(record, []));
}

export function textsHash({ appeal, putOffs, about }: MatchTexts): string {
  return createHash('sha256')
    .update(JSON.stringify([appeal, putOffs, about]))
    .digest('hex')
    .slice(0, 32);
}

function namePattern(names: readonly string[]): RegExp | null {
  const usable = [...new Set(names.map((name) => name.trim()))].filter((name) => name.length >= MIN_NAME_CHARACTERS);
  if (!usable.length) return null;
  const choices = usable
    .sort((a, b) => b.length - a.length)
    .map((name) =>
      name
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+')
        .replace(/['\u2019]/g, "['\\u2019]"),
    );
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${choices.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}
