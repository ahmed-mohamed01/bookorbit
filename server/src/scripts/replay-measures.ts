import { normalizeTitleText } from '../common/text-match/title-match';
import type { BookRecord } from '../modules/recommendations/pipeline/book-record';
import { median } from '../modules/recommendations/pipeline/feel';
import { bookLane } from '../modules/recommendations/pipeline/genre-lane';
import { seriesToken, workTitleParts } from '../modules/recommendations/pipeline/work-identity';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import type { SavedTaste, TasteWork } from '../modules/recommendations/tastes/taste-identity';

export interface PlaceSummary {
  series: number;
  placed: number;
  /** Null when the middle series has no place. */
  middle: number | null;
  top20: number;
  top50: number;
  meanReciprocal: number;
}

/** A series without a place counts as last, so a way gains nothing by leaving one out. */
export function placeSummary(places: readonly (number | null)[]): PlaceSummary {
  const share = (limit: number) => (places.length ? places.filter((place) => place !== null && place <= limit).length / places.length : 0);
  const middle = median(places.map((place) => place ?? Infinity));
  return {
    series: places.length,
    placed: places.filter((place) => place !== null).length,
    middle: middle === undefined || middle === Infinity ? null : middle,
    top20: share(20),
    top50: share(50),
    meanReciprocal: places.length ? places.reduce<number>((total, place) => total + (place ? 1 / place : 0), 0) / places.length : 0,
  };
}

/** What the reader's rows and tastes must and must not hold. The names come from a file, as they are one reader's. */
export interface ReplayChecks {
  /** Other titles and series names of a book named below. */
  names?: Record<string, string[]>;
  together: [string, string][];
  apart: [string, string][];
  inNoRow: string[];
  periodPieceGenres: string[];
}

export interface CheckResult {
  check: string;
  pass: boolean;
  detail: string;
}

export function readChecks(value: unknown): ReplayChecks {
  const raw = (value ?? {}) as Partial<Record<keyof ReplayChecks, unknown>>;
  const texts = (list: unknown): list is string[] => Array.isArray(list) && list.every((text) => typeof text === 'string' && !!text.trim());
  const pairs = (list: unknown) => Array.isArray(list) && list.every((pair) => texts(pair) && pair.length === 2);
  const names = raw.names === undefined || (typeof raw.names === 'object' && raw.names !== null && Object.values(raw.names).every(texts));
  if (!names || !pairs(raw.together) || !pairs(raw.apart) || !texts(raw.inNoRow) || !texts(raw.periodPieceGenres)) {
    throw new Error('The checks file needs "together" and "apart" (pairs of names), "inNoRow" and "periodPieceGenres", and may have "names".');
  }
  return raw as ReplayChecks;
}

/** Whole titles and series names only: a one-word name is not every book with that word in its title. */
export function isNamed(work: { title: string; seriesName?: string | null }, names: readonly string[]): boolean {
  const { full, main } = workTitleParts(work.title);
  const series = seriesToken(work.seriesName ?? '');
  return names.some((name) => {
    const wanted = workTitleParts(name).full;
    return wanted === full || wanted === main || (!!series && series === seriesToken(name));
  });
}

function namesOf({ names }: ReplayChecks, name: string): string[] {
  return [name, ...(names?.[name] ?? [])];
}

export function pairChecks(checks: ReplayChecks, tastes: readonly SavedTaste[]): CheckResult[] {
  const holders = (name: string) => {
    const found = (works: readonly TasteWork[]) => works.some((work) => isNamed(work, namesOf(checks, name)));
    return tastes.flatMap(({ core, also }, index) => (found(core) || found(also) ? [index] : []));
  };
  const where = (name: string, own: number[]) => `${name}: ${own.map((index) => tastes[index].name).join(', ') || 'no taste'}`;
  const judge = ([first, second]: [string, string], together: boolean): CheckResult => {
    const [a, b] = [holders(first), holders(second)];
    const shared = a.some((taste) => b.includes(taste));
    const untested = !together && (!a.length || !b.length) ? ' (nothing to compare)' : '';
    return {
      check: `${first} ${together ? 'with' : 'apart from'} ${second}`,
      pass: shared === together,
      detail: `${where(first, a)}; ${where(second, b)}${untested}`,
    };
  };
  return [...checks.together.map((pair) => judge(pair, true)), ...checks.apart.map((pair) => judge(pair, false))];
}

export interface ShownBook {
  row: string;
  rowTitle: string;
  title: string;
  seriesName: string | null;
  won: boolean;
  /** Null when only the row itself is known, as for the next volumes of a series. */
  store: DiscoverTitle | null;
  record: BookRecord | null;
  /** Whether it fits a taste. Undefined when it cannot be compared. */
  fits: boolean | undefined;
}

export interface RowIds {
  tastePrefix: string;
  highly: string;
  outside: string;
}

export function rowChecks(checks: ReplayChecks, books: readonly ShownBook[], ids: RowIds): CheckResult[] {
  const none = (check: string, bad: (book: ShownBook) => boolean): CheckResult => {
    const found = books.filter(bad);
    return { check, pass: !found.length, detail: found.map(({ title, rowTitle }) => `${title} (${rowTitle})`).join('; ') };
  };
  return [
    ...checks.inNoRow.map((name) => none(`${name} in no row`, (book) => isNamed(book, namesOf(checks, name)))),
    none('Nothing in "Outside your usual" fits a taste', ({ row, fits }) => row === ids.outside && fits !== false),
    none('Every book in "Highly recommended for you" fits a taste', ({ row, fits }) => row === ids.highly && fits !== true),
    none(
      'No award winner that its store calls historical in a taste row (a thriller set in the past may belong in one)',
      (book) => book.row.startsWith(ids.tastePrefix) && book.won && isPeriodPiece(book, checks.periodPieceGenres),
    ),
  ];
}

const SPECULATIVE = 'Science Fiction & Fantasy';

/** Historical fantasy has the same words in its genres and is no period piece. */
function isPeriodPiece({ store, record }: ShownBook, genres: readonly string[]): boolean {
  const wanted = new Set(genres.map(normalizeTitleText));
  const paths = (store?.genres ?? []).filter(([top]) => top !== SPECULATIVE);
  return [...paths.flat(), ...(record?.subgenres ?? [])].some((genre) => wanted.has(normalizeTitleText(genre)));
}

const READ_GENRES = /science fiction|\bsci fi\b|fantasy|thriller|litrpg|cyberpunk|space opera|dystopia/;

export type ReadKind = 'read' | 'unread' | 'unknown';

/** Whether a book is of a kind this reader reads: science fiction, fantasy or a thriller, or nonfiction that fits a taste. */
export function readKind({ store, record, fits }: Pick<ShownBook, 'store' | 'record' | 'fits'>): ReadKind {
  const lane = store && bookLane(store);
  const kind = record?.kind ?? (lane === 'nonfiction' ? 'nonfiction' : lane ? 'fiction' : null);
  if (kind === null) return 'unknown';
  if (kind === 'nonfiction') return fits ? 'read' : 'unread';
  if (lane === 'litrpg' || lane === 'science_fiction' || lane === 'fantasy') return 'read';
  // "Mystery, Thriller & Suspense" also holds every cosy mystery, so there only the narrower names count.
  const genres = (store?.genres ?? []).flatMap(([top, ...rest]) => (top?.startsWith('Mystery') ? rest : [top, ...rest]));
  const words = [...genres, ...(record?.subgenres ?? [])].map((text) => normalizeTitleText(text ?? ''));
  return words.some((text) => READ_GENRES.test(text)) ? 'read' : 'unread';
}
