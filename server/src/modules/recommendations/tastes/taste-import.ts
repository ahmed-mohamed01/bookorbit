import { randomUUID } from 'node:crypto';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { ReadingRow } from '../pipeline/seed-selection';
import { sameWork } from '../pipeline/work-identity';
import { sameSeries, type TasteBook } from './taste-books';
import type { SavedTaste, TasteWork } from './taste-identity';
import type { StoredTastes } from './taste-store.repository';

/** A book as a file names it: by title, and by author too when a title is not enough. */
export interface NamedBook {
  title: string;
  authors: string[];
}

/** One group of a file, with no database IDs in it. */
export interface NamedTaste {
  name: string;
  shares: string;
  strength: number | null;
  core: NamedBook[];
  also: NamedBook[];
}

export interface TasteFile {
  tastes: NamedTaste[];
  alone: NamedBook[];
}

export interface ImportedTastes {
  stored: StoredTastes;
  /** Titles the reader has not liked, by this file's spelling. */
  notFound: string[];
  /** Titles that more than one liked book answers to. */
  ambiguous: string[];
  /** Groups left out because none of their books was found. */
  empty: string[];
}

const SUBTITLE = /\s*(?:[:([]|,?\s+vol(?:ume)?\.?\s*\d).*$/i;

/** Reads a file of groups. Throws with the place of the first thing that is wrong. */
export function readTasteFile(value: unknown): TasteFile {
  const file = asObject(value, 'The file');
  const tastes = asList(file.tastes, 'tastes').map((entry, index): NamedTaste => {
    const at = `tastes[${index}]`;
    const taste = asObject(entry, at);
    const { name, shares = '', strength = null } = taste;
    if (typeof name !== 'string' || !name.trim()) throw new Error(`${at}.name must be text`);
    if (typeof shares !== 'string') throw new Error(`${at}.shares must be text`);
    if (strength !== null && (typeof strength !== 'number' || !Number.isFinite(strength))) throw new Error(`${at}.strength must be a number`);
    return { name: name.trim(), shares, strength, core: readBooks(taste.core, `${at}.core`), also: readBooks(taste.also ?? [], `${at}.also`) };
  });
  if (!tastes.length) throw new Error('tastes is empty');
  return { tastes, alone: readBooks(file.alone ?? [], 'alone') };
}

/** Makes a reader's saved groups of a file's, from the books this reader likes in this library. */
export function importTastes(file: TasteFile, books: readonly TasteBook[], rows: readonly ReadingRow[]): ImportedTastes {
  const liked = books.filter(({ verdict }) => verdict > 0);
  const notFound = new Set<string>();
  const ambiguous = new Set<string>();
  const find = (named: NamedBook): TasteBook[] => {
    const found = booksNamed(named, liked, rows);
    if (!found.length) notFound.add(named.title);
    if (found.length > 1) ambiguous.add(named.title);
    return found.length === 1 ? found : [];
  };

  const cores = file.tastes.map(({ core }) => core.flatMap(find));
  const taken = new Set<string>();
  const empty: string[] = [];
  const tastes = file.tastes.flatMap(({ name, shares, strength, also }, index): SavedTaste[] => {
    // A book is at the core of one group only: the first that names it.
    const core = unique(cores[index]).filter(({ key }) => !taken.has(key));
    if (!core.length) {
      empty.push(name);
      return [];
    }
    for (const { key } of core) taken.add(key);
    const keys = new Set(core.map(({ key }) => key));
    const beside = unique(also.flatMap(find)).filter(({ key }) => !keys.has(key));
    return [
      {
        id: randomUUID(),
        name,
        shares,
        strength: strength ?? core.reduce((sum, { verdict, weight }) => sum + verdict * weight, 0),
        core: core.map(nearWork),
        also: beside.map(nearWork),
        hidden: false,
        namedFor: [...keys],
      },
    ];
  });
  const inTaste = new Set(tastes.flatMap(({ core, also }) => [...core, ...also]).map(({ key }) => key));
  const alone = unique(file.alone.flatMap(find)).filter(({ key }) => !inTaste.has(key));
  return {
    stored: {
      tastes: tastes.sort((a, b) => b.strength - a.strength),
      alone: alone.map(workOf),
      unknown: [],
      // With these a build keeps the groups as they are until enough of their books have records.
      judged: [...inTaste],
    },
    notFound: [...notFound],
    ambiguous: [...ambiguous],
    empty,
  };
}

/** The liked books a name fits: by the whole title first, then without subtitles, and by any volume of a liked series. */
function booksNamed({ title, authors }: NamedBook, liked: readonly TasteBook[], rows: readonly ReadingRow[]): TasteBook[] {
  const wanted = new Set(authors.map(normalizeTitleText));
  const byAuthor = (book: { authors: string[] }) => !wanted.size || book.authors.some((author) => wanted.has(normalizeTitleText(author)));
  for (const plain of [normalizeTitleText, mainTitle]) {
    const name = plain(title);
    if (!name) continue;
    const fits = (book: { title: string; authors: string[] }) => plain(book.title) === name && byAuthor(book);
    const direct = liked.filter(fits);
    if (direct.length) return unique(direct);
    const volumes = rows.filter(fits);
    const spoken = liked.filter((book) => volumes.some((row) => sameWork(book, row) || sameSeries(book, row)));
    if (spoken.length) return unique(spoken);
  }
  return [];
}

function mainTitle(title: string): string {
  return normalizeTitleText(title.replace(SUBTITLE, ''));
}

function unique(books: readonly TasteBook[]): TasteBook[] {
  return [...new Map(books.map((book) => [book.key, book])).values()];
}

function workOf({ key, title, authors, seriesName, audibleId }: TasteBook): TasteWork {
  return { key, title, authors, seriesName, audibleId };
}

function nearWork(book: TasteBook) {
  return { ...workOf(book), nearness: 1 };
}

function readBooks(value: unknown, at: string): NamedBook[] {
  return asList(value, at).map((entry, index): NamedBook => {
    if (typeof entry === 'string' && entry.trim()) return { title: entry, authors: [] };
    const book = asObject(entry, `${at}[${index}]`);
    const authors = book.authors ?? (book.author === undefined ? [] : [book.author]);
    if (typeof book.title !== 'string' || !book.title.trim()) throw new Error(`${at}[${index}].title must be text`);
    if (!Array.isArray(authors) || !authors.every((author) => typeof author === 'string'))
      throw new Error(`${at}[${index}].authors must be a list of names`);
    return { title: book.title, authors };
  });
}

function asList(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${at} must be a list`);
  return value;
}

function asObject(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${at} must be an object`);
  return value as Record<string, unknown>;
}
