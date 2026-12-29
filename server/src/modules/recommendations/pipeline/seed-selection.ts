import type { ReadStatus } from '@bookorbit/types';
import { EXCLUDED_PICK_TITLE_PATTERN, MAX_DISLIKED_SEEDS, MAX_SEEDS_PER_AUTHOR, MAX_SEEDS_PER_SERIES, SEED_WEIGHTS } from '../discover.constants';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import type { CawpileLetter } from './book-record';
import { primarySeries } from './pick-filter';
import type { SeedList } from './pick-scoring';
import { isFinished, opinionWeight, recency, unitWeight } from './seed-weight';
import { authorToken, seriesToken, workTitleParts, type WorkRef } from './work-identity';

const DISLIKED_RATING = 2;

export interface ReadingRow {
  bookId: number;
  groupKey: string;
  title: string;
  authors: string[];
  seriesName: string | null;
  seriesIndex: string | null;
  audibleId: string | null;
  goodreadsId?: string | null;
  status: ReadStatus;
  rating: number | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** The last change to the status, its dates or its source. */
  statusChangedAt: Date | null;
  ratedAt: Date | null;
  firstSessionAt: Date | null;
  lastSessionAt: Date | null;
  /** The furthest progress over the book's formats, 0 to 100. */
  progress?: number | null;
  /** CAWPILE Enjoyment, 1 to 10, when the reader rated with CAWPILE. */
  enjoyment?: number | null;
  /** Finished reads of the book: reading_attempts with outcome 'completed', not deleted. */
  completedReads?: number;
  /** Seconds of reading and listening over all its sessions. */
  readSeconds?: number | null;
  /** The six scores besides Enjoyment, 1 to 10, when the reader used CAWPILE. */
  cawpile?: Record<CawpileLetter, number> | null;
  cawpileVariant?: 'fiction' | 'nonfiction' | null;
  /** The start of the library's own blurb, as stored: may hold markup. */
  description?: string | null;
  /** The library's genre names for the book, by name. */
  genres?: string[];
}

export interface Seed {
  title: string;
  authors: string[];
  seriesName: string | null;
  audibleId: string | null;
  goodreadsId?: string | null;
  rank: number;
  /** Which entry of the reader's units it stands for. */
  unit: number;
  /** The unit's weight with its recency, negative when the reader disliked it. */
  weight: number;
  /** Too lukewarm to name a row after. */
  lukewarm: boolean;
  rating?: number | null;
  finishedAt?: Date | null;
}

export interface KnownBooks {
  works: (WorkRef & { audibleId: string | null })[];
  series: { token: string; authorTokens: string[] }[];
}

export interface ReadingWork extends WorkRef {
  seriesName: string | null;
  audibleId: string | null;
  goodreadsId?: string | null;
  statuses: Set<ReadStatus>;
  rating: number | null;
  /** When the reader last showed what they think of it. */
  at: Date | null;
  finished: boolean;
  finishedAt?: Date | null;
}

/** One series, or one book outside any, with every work of it the reader has an opinion on, the best seed first. */
export interface ReadingUnit {
  works: (ReadingWork & { weight: number })[];
  finished: number;
  weight: number;
  recency: number;
  at: Date | null;
}

/** For each row, the index of the first row that is an edition of the same work. */
export function readingGroups(rows: ReadingRow[]): number[] {
  const parents = rows.map((_, index) => index);
  const byGroup = new Map<string, number>();
  const byFullTitle = new Map<string, number>();
  const byMainTitle = new Map<string, { bare?: number; pending: number[] }>();

  function root(index: number): number {
    while (index !== parents[index]) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  }

  function link(index: number, other: number): void {
    const a = root(index);
    const b = root(other);
    parents[Math.max(a, b)] = Math.min(a, b);
  }

  for (const [index, row] of rows.entries()) {
    const group = byGroup.get(row.groupKey);
    if (group === undefined) byGroup.set(row.groupKey, index);
    else link(index, group);

    const { full, main, bare, volume } = workTitleParts(row.title);
    if (!full) continue;
    for (const author of distinctAuthorTokens(row.authors)) {
      const fullKey = JSON.stringify([author, full, volume]);
      const exact = byFullTitle.get(fullKey);
      if (exact === undefined) byFullTitle.set(fullKey, index);
      else link(index, exact);

      const mainKey = JSON.stringify([author, main]);
      const matches = byMainTitle.get(mainKey) ?? { pending: [] };
      // Only a bare title can connect editions that carry different subtitles or volume numbers.
      if (matches.bare !== undefined) link(index, matches.bare);
      else if (bare && !volume) {
        matches.bare = index;
        for (const other of matches.pending) link(index, other);
        matches.pending = [];
      } else matches.pending.push(index);
      byMainTitle.set(mainKey, matches);
    }
  }
  return parents.map((_, index) => root(index));
}

function latest(...dates: (Date | null)[]): Date | null {
  return dates.reduce((last, date) => (date && (!last || date > last) ? date : last), null);
}

function opinionDate({ status, finishedAt, ratedAt, lastSessionAt, statusChangedAt }: ReadingRow): Date | null {
  // A book being read again has no finish date, and one given up has only the day its status changed.
  if (status === 'rereading') return latest(finishedAt, lastSessionAt) ?? ratedAt ?? statusChangedAt;
  return finishedAt ?? ratedAt ?? (status === 'abandoned' ? statusChangedAt : null);
}

function readingWorks(rows: ReadingRow[]): ReadingWork[] {
  const groups = readingGroups(rows);
  const works = new Map<number, ReadingWork>();

  for (const [index, row] of rows.entries()) {
    const { title, authors, seriesName, audibleId, goodreadsId, status, rating } = row;
    const at = opinionDate(row);
    const group = groups[index];
    const work = works.get(group);

    if (!work) {
      works.set(group, {
        title,
        authors,
        seriesName,
        audibleId,
        goodreadsId,
        statuses: new Set([status]),
        rating,
        at,
        finished: false,
        finishedAt: row.finishedAt,
      });
      continue;
    }

    const proper = !EXCLUDED_PICK_TITLE_PATTERN.test(title);
    const currentProper = !EXCLUDED_PICK_TITLE_PATTERN.test(work.title);
    if (proper && !currentProper) {
      work.title = title;
      work.authors = authors;
      work.seriesName = seriesName ?? work.seriesName;
      work.audibleId = audibleId;
    } else if (proper === currentProper) {
      work.audibleId ??= audibleId;
    }
    work.goodreadsId = proper && !currentProper ? (goodreadsId ?? work.goodreadsId) : (work.goodreadsId ?? goodreadsId);
    work.statuses.add(status);
    work.finishedAt = latest(work.finishedAt ?? null, row.finishedAt);
    work.rating = mergedRating(work.rating, rating);
    work.at = latest(work.at, at);
  }

  return [...works.values()].map((work) => ({ ...work, finished: isFinished(work.statuses) }));
}

/** A low rating on any edition stands, and otherwise the highest one does. */
function mergedRating(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return a ?? b;
  return Math.min(a, b) <= DISLIKED_RATING ? Math.min(a, b) : Math.max(a, b);
}

function distinctAuthorTokens(authors: string[]): string[] {
  return [...new Set(authors.map(authorToken).filter(Boolean))];
}

function seriesUnits(works: ReadingWork[]): ReadingWork[][] {
  const units: ReadingWork[][] = [];
  const bySeries = new Map<string, { authors: Set<string>; works: ReadingWork[] }[]>();
  for (const work of works) {
    const token = seriesToken(work.seriesName ?? '');
    const authors = distinctAuthorTokens(work.authors);
    const namesakes = bySeries.get(token) ?? [];
    const same = token ? namesakes.find((entry) => authors.some((author) => entry.authors.has(author))) : undefined;
    if (same) {
      same.works.push(work);
      for (const author of authors) same.authors.add(author);
      continue;
    }
    const unit = [work];
    units.push(unit);
    if (token) bySeries.set(token, [...namesakes, { authors: new Set(authors), works: unit }]);
  }
  return units;
}

const newestFirst = (a: { at: Date | null }, b: { at: Date | null }) => (b.at?.getTime() ?? -Infinity) - (a.at?.getTime() ?? -Infinity) || 0;

export function readingUnits(rows: ReadingRow[], now: Date): ReadingUnit[] {
  return seriesUnits(readingWorks(rows)).flatMap((members) => {
    const finished = members.filter((work) => work.finished).length;
    const works = members.flatMap((work) => {
      const weight = opinionWeight({ statuses: work.statuses, rating: work.rating, seriesFinished: finished });
      return weight === null ? [] : [{ ...work, weight }];
    });
    if (!works.length) return [];

    works.sort((a, b) => b.weight - a.weight || newestFirst(a, b));
    const weight = unitWeight(
      works.map((work) => work.weight),
      finished,
    );
    const at = latest(...works.filter((work) => Math.sign(work.weight) === Math.sign(weight)).map((work) => work.at));
    return [{ works, finished, weight, recency: recency(at, now), at }];
  });
}

/** The strongest units first, each with its best books in a row, so a book without a match can give way to the next. */
export function selectSeeds(units: ReadingUnit[]): Seed[] {
  return units
    .map((unit, index) => ({ ...unit, index, strength: unit.weight * unit.recency }))
    .filter(({ weight }) => weight > 0)
    .sort((a, b) => b.strength - a.strength || newestFirst(a, b))
    .flatMap(({ works, index, strength }) =>
      works
        .filter(({ weight }) => weight > 0)
        .slice(0, MAX_SEEDS_PER_SERIES)
        .map((work) => toSeed(work, index, strength)),
    )
    .map((seed, rank) => ({ ...seed, rank }));
}

/** The books whose similar titles lose score, newest first. */
export function selectDislikedSeeds(units: ReadingUnit[]): Seed[] {
  return units
    .map((unit, index) => ({ ...unit, index }))
    .filter(({ weight }) => weight < 0)
    .sort(newestFirst)
    .slice(0, MAX_DISLIKED_SEEDS)
    .map(({ works, index, weight, recency: recent }, rank) => ({ ...toSeed(works.at(-1)!, index, weight * recent), rank }));
}

function toSeed(
  { title, authors, seriesName, audibleId, goodreadsId, weight, rating, finishedAt }: ReadingUnit['works'][number],
  unit: number,
  strength: number,
): Omit<Seed, 'rank'> {
  return {
    title,
    authors,
    seriesName,
    audibleId,
    ...(goodreadsId ? { goodreadsId } : {}),
    unit,
    weight: strength,
    rating,
    ...(finishedAt ? { finishedAt } : {}),
    lukewarm: weight <= SEED_WEIGHTS.ratedThree,
  };
}

type MatchedSeed = Pick<SeedList, 'seed' | 'match'>;
type SeedForCaps = { seed: Seed; match?: MatchedSeed['match'] };

function seriesKeys({ seed, match }: SeedForCaps): string[] {
  const primary = match ? primarySeries(match) : null;
  const names = [seed.seriesName, primary?.name].flatMap((name) => {
    const token = seriesToken(name ?? '');
    return token ? [`name:${token}`] : [];
  });
  if (primary?.asin) names.push(`asin:${primary.asin}`);
  return [...new Set(names)];
}

export function withinSeedCaps(candidate: SeedForCaps, accepted: readonly MatchedSeed[]): boolean {
  const series = accepted.map(seriesKeys);
  if (seriesKeys(candidate).some((key) => series.filter((keys) => keys.includes(key)).length >= MAX_SEEDS_PER_SERIES)) return false;

  const authors = accepted.map(({ seed }) => distinctAuthorTokens(seed.authors));
  return distinctAuthorTokens(candidate.seed.authors).every(
    (author) => authors.filter((tokens) => tokens.includes(author)).length < MAX_SEEDS_PER_AUTHOR,
  );
}

export function knownBooks(rows: ReadingRow[]): KnownBooks {
  const works: KnownBooks['works'] = [];
  const series: KnownBooks['series'] = [];

  for (const { status, rating, title, authors, seriesName, audibleId } of rows) {
    if (rating === null && (status === 'unread' || status === 'want_to_read')) continue;

    works.push({ title, authors, audibleId: normalizeDiscoverAsin(audibleId) });
    const token = seriesToken(seriesName ?? '');
    if (token) series.push({ token, authorTokens: distinctAuthorTokens(authors) });
  }

  return { works, series };
}
