import { normalizeTitleText } from '../../../common/text-match/title-match';
import { unitKey } from '../pipeline/anchors';
import type { LikedWork } from '../pipeline/liked-work';
import type { ReadingRow } from '../pipeline/seed-selection';
import { indexWorksByAuthor, worksByAuthor } from '../pipeline/shared-lists';
import { verdictOf, type PoolMember } from '../pipeline/taste-pool';
import { sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { TOP_VERDICT } from './taste-constants';

const OPENED = new Set<ReadingRow['status']>(['read', 'rereading', 'reading', 'abandoned']);
const SERIES_WORDS = /(?<= )(?:the|series|saga|cycle|trilogy|novels?)(?= )/g;
/** A shorter name inside a longer one is often another series, as when a later era takes the first one's name. */
const LOOSE_NAME_CHARACTERS = 8;

export interface SeriesRef {
  seriesName: string | null;
  authors: string[];
}

/** The book that speaks for one series, or for itself, and what the reader made of it. */
export interface TasteBook extends WorkRef, SeriesRef {
  key: string;
  audibleId: string | null;
  verdict: number;
  weight: number;
  /** Volumes of the series the reader has opened or rated. */
  volumes: number;
  /** The reader's best: it can be a taste by itself. */
  top: boolean;
  /** The mean of the reader's own ratings of it or its volumes, out of ten. Null when none is rated. */
  rating?: number | null;
  /** The reader's own row of this book, when the library has it. */
  row: ReadingRow | null;
}

interface Unit {
  member: PoolMember;
  /** Every spelling of the series and every author seen, so a third spelling finds it too. */
  refs: SeriesRef[];
  rows: ReadingRow[];
}

/**
 * The likes that count for tastes: a verdict on the book itself replaces one, but owning or reading it does not. A like on
 * a book the reader has takes the library's names, so it joins that book's own evidence rather than standing beside it.
 */
export function tasteLikes(likes: readonly LikedWork[], rows: readonly ReadingRow[]): LikedWork[] {
  const byAuthor = indexWorksByAuthor(rows);
  return likes.flatMap((like) => {
    const own = [...worksByAuthor(like, byAuthor)].filter((row) => sameWork(like, row));
    if (!own.length) return [like];
    if (own.some((row) => verdictOf(row) !== null)) return [];
    const { title, authors, seriesName, audibleId } = own[0];
    return [{ ...like, title, authors, seriesName: seriesName ?? like.seriesName, audibleId: audibleId ?? like.audibleId }];
  });
}

/** The same series, though its name is spelled two ways or another author comes first. */
export function sameSeries(a: SeriesRef, b: SeriesRef): boolean {
  const [first, second] = [plainSeries(a.seriesName), plainSeries(b.seriesName)];
  if (!first || !second) return false;
  const loose = Math.min(first.length, second.length) > LOOSE_NAME_CHARACTERS;
  if (first !== second && !(loose && (` ${first} `.includes(` ${second} `) || ` ${second} `.includes(` ${first} `)))) return false;
  const surnames = new Set(a.authors.map(surname).filter(Boolean));
  return b.authors.some((author) => surnames.has(surname(author)));
}

/** Tells whether a book is one of these works, or of one's series. Indexed, as a reader may have thousands of them. */
export function amongWorks(works: readonly (WorkRef & { seriesName?: string | null })[]): (book: WorkRef & SeriesRef) => boolean {
  const byAuthor = indexWorksByAuthor(works);
  const bySurname = new Map<string, SeriesRef[]>();
  for (const { seriesName, authors } of works) {
    if (!seriesName) continue;
    for (const name of new Set(authors.map(surname).filter(Boolean))) {
      const named = bySurname.get(name);
      if (named) named.push({ seriesName, authors });
      else bySurname.set(name, [{ seriesName, authors }]);
    }
  }
  return (book) =>
    [...worksByAuthor(book, byAuthor)].some((work) => sameWork(book, work)) ||
    (!!book.seriesName && book.authors.some((author) => bySurname.get(surname(author))?.some((other) => sameSeries(book, other))));
}

/** One book for each series in the pool, strongest first. A series is judged by the first volume the reader opened. */
export function tasteBooks(pool: readonly PoolMember[], rows: readonly ReadingRow[]): TasteBook[] {
  const byUnit = new Map<string, ReadingRow[]>();
  for (const row of rows) {
    if (!OPENED.has(row.status) && row.rating === null) continue;
    const key = unitKey(row);
    byUnit.set(key, [...(byUnit.get(key) ?? []), row]);
  }
  const strength = ({ verdict, weight }: PoolMember) => Math.abs(verdict) * weight;
  const units: Unit[] = [];
  for (const member of [...pool].sort((a, b) => strength(b) - strength(a))) {
    const own = byUnit.get(unitKey(member)) ?? [];
    const known = units.find(
      (unit) => Math.sign(unit.member.verdict) === Math.sign(member.verdict) && unit.refs.some((ref) => sameSeries(ref, member)),
    );
    if (known) {
      known.rows.push(...own);
      known.refs.push(member);
    } else units.push({ member, refs: [member], rows: [...own] });
  }

  const books = new Map<string, TasteBook>();
  for (const { member, rows: own } of units) {
    const first = member.seriesName ? firstVolume(own) : null;
    const { title, authors, seriesName, audibleId } = first ?? member;
    const key = workKey({ title, authors });
    const id = `${Math.sign(member.verdict)}:${key}`;
    if (books.has(id)) continue;
    books.set(id, {
      key,
      title,
      authors,
      seriesName,
      audibleId,
      verdict: member.verdict,
      weight: member.weight,
      volumes: new Set(own.map(workKey)).size,
      top: member.verdict >= TOP_VERDICT,
      rating: meanRating(own),
      row: first ?? own.find((row) => workKey(row) === key) ?? null,
    });
  }
  return [...books.values()];
}

/** CAWPILE Enjoyment says it better than stars do, as in `verdictOf`. */
function meanRating(rows: readonly ReadingRow[]): number | null {
  const ratings = rows.flatMap(({ enjoyment, rating }) => enjoyment ?? (rating === null ? [] : rating * 2));
  return ratings.length ? ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length : null;
}

function firstVolume(rows: readonly ReadingRow[]): ReadingRow | null {
  let first: { row: ReadingRow; index: number } | null = null;
  for (const row of rows) {
    const index = Number.parseFloat(row.seriesIndex ?? '');
    if (index >= 1 && (!first || index < first.index)) first = { row, index };
  }
  return first?.row ?? null;
}

function plainSeries(name: string | null): string {
  return ` ${normalizeTitleText(name ?? '')} `.replace(SERIES_WORDS, '').replace(/\s+/g, ' ').trim();
}

function surname(author: string): string {
  return normalizeTitleText(author).split(' ').at(-1) ?? '';
}
