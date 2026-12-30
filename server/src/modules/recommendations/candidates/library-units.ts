import { languageSubtagOf } from '@bookorbit/types';

import type { LikedWork } from '../pipeline/liked-work';
import { unitKey } from '../pipeline/anchors';
import type { ReadingRow } from '../pipeline/seed-selection';
import { authorToken, sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { sameSeries, type TasteBook } from '../tastes/taste-books';

export interface LibraryVolume extends WorkRef {
  seriesName: string | null;
  seriesIndex: string | null;
  audibleId: string | null;
  language: string | null;
}

/** A series or a standalone book of a library, with what the reader made of it. */
export interface LibraryUnit {
  key: string;
  /** The first two volumes and the last, which are all that is asked about. */
  volumes: LibraryVolume[];
  /** Above 0 when the reader liked it. Null when they gave no opinion. */
  verdict: number | null;
  read: boolean;
}

const DEFAULT_LANGUAGE = 'en';

export function languageOf(name: string | null | undefined): string | null {
  return name ? (languageSubtagOf(name) ?? name.toLowerCase()) : null;
}

/** A volume with the keys of its series or standalone book and of the work, which take a while to work out. */
export interface KeyedVolume {
  volume: LibraryVolume;
  unit: string;
  work: string;
}

/** Null for a volume that names no title or author. */
export function keyedVolume(volume: LibraryVolume): KeyedVolume | null {
  if (!volume.title.trim() || !volume.authors.some(authorToken)) return null;
  return { volume, unit: unitKey(volume), work: workKey(volume) };
}

/** Gathers volumes in any order and keeps few of each series, so a large library fits in memory. */
export class LibraryUnits {
  private readonly volumes = new Map<string, KeyedVolume[]>();
  private readonly read = new Set<string>();

  add(volume: LibraryVolume): string | null {
    const keyed = keyedVolume(volume);
    return keyed && this.addKeyed(keyed);
  }

  addKeyed(keyed: KeyedVolume): string {
    const { volume, unit: key, work } = keyed;
    const known = this.volumes.get(key) ?? [];
    const same = known.findIndex((own) => own.work === work);
    // The library's row of a book says its language, the reader's own row does not.
    if (same >= 0) {
      const { volume: own } = known[same];
      known[same] = { ...known[same], volume: { ...own, language: own.language ?? volume.language } };
    } else known.push(keyed);
    known.sort((a, b) => place(a.volume) - place(b.volume));
    this.volumes.set(key, known.length > 3 ? [known[0], known[1], known.at(-1)!] : known);
    return key;
  }

  addReader(rows: readonly ReadingRow[], likes: readonly LikedWork[]): void {
    for (const { title, authors, seriesName, seriesIndex, audibleId, status } of rows) {
      const key = this.add({ title, authors, seriesName, seriesIndex, audibleId, language: null });
      if (key && status !== 'unread') this.read.add(key);
    }
    for (const { title, authors, seriesName, audibleId } of likes)
      this.add({ title, authors, seriesName, seriesIndex: null, audibleId, language: null });
  }

  /** Liked ones first, best first, then the read, then the rest. */
  ranked(books: readonly TasteBook[]): LibraryUnit[] {
    const verdictOf = verdicts(books);
    const units = [...this.volumes].map(([key, known]) => {
      const volumes = known.map(({ volume }) => volume);
      return { key, volumes, verdict: verdictOf(key, volumes[0]), read: this.read.has(key) };
    });
    return units.sort(compareUnits);
  }
}

export function tierOf({ verdict, read }: Pick<LibraryUnit, 'verdict' | 'read'>): number {
  if (verdict !== null && verdict > 0) return 0;
  return read ? 1 : 2;
}

function compareUnits(a: LibraryUnit, b: LibraryUnit): number {
  const tier = tierOf(a);
  return tier - tierOf(b) || (tier ? 0 : b.verdict! - a.verdict!) || (a.key < b.key ? -1 : 1);
}

/** The language most books the reader opened are in, or most of the library when none of those say. */
export function mainLanguage(units: readonly LibraryUnit[]): string {
  for (const group of [units.filter((unit) => tierOf(unit) < 2), units]) {
    const counts = new Map<string, number>();
    for (const { volumes } of group) {
      const language = languageOf(volumes[0].language);
      if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
    }
    const [most] = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (most) return most[0];
  }
  return DEFAULT_LANGUAGE;
}

function place({ seriesIndex }: LibraryVolume): number {
  const index = Number.parseFloat(seriesIndex ?? '');
  // A prequel is not where a series begins.
  return Number.isFinite(index) ? (index >= 1 ? index : 1_000 + index) : 10_000;
}

/** A series the library spells in two ways has one book that speaks for it, so the names are compared too. */
function verdicts(books: readonly TasteBook[]): (key: string, volume: LibraryVolume) => number | null {
  const byKey = new Map<string, number>();
  const byAuthor = new Map<string, TasteBook[]>();
  for (const book of books) {
    byKey.set(unitKey(book), Math.max(book.verdict, byKey.get(unitKey(book)) ?? -Infinity));
    for (const author of new Set(book.authors.map(authorToken).filter(Boolean))) byAuthor.set(author, [...(byAuthor.get(author) ?? []), book]);
  }
  return (key, volume) => {
    const known = byKey.get(key);
    if (known !== undefined) return known;
    const near = volume.authors.flatMap((author) => byAuthor.get(authorToken(author)) ?? []);
    const same = near.filter((book) => sameSeries(book, volume) || sameWork(book, volume)).map(({ verdict }) => verdict);
    return same.length ? Math.max(...same) : null;
  };
}
