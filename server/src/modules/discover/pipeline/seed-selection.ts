import type { ReadStatus } from '@bookorbit/types';
import { EXCLUDED_PICK_TITLE_PATTERN, MAX_SEEDS_PER_AUTHOR, MAX_SEEDS_PER_SERIES } from '../discover.constants';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import { primarySeries } from './pick-filter';
import type { SeedList } from './pick-scoring';
import { authorToken, seriesToken, workTitleParts, type WorkRef } from './work-identity';

const TOP_SEED_RATING = 5;
const HIGH_SEED_RATING = 4;
const EXCLUDED_RATINGS = new Set([1, 2]);
const UNFINISHED_TIMESTAMP = Number.MIN_SAFE_INTEGER;

export interface ReadingRow {
  bookId: number;
  groupKey: string;
  title: string;
  authors: string[];
  seriesName: string | null;
  seriesIndex: string | null;
  audibleId: string | null;
  status: ReadStatus;
  rating: number | null;
  finishedAt: Date | null;
}

export interface Seed {
  title: string;
  authors: string[];
  seriesName: string | null;
  audibleId: string | null;
  rank: number;
}

export interface KnownBooks {
  works: (WorkRef & { audibleId: string | null })[];
  series: { token: string; authorTokens: string[] }[];
}

interface SeedCandidate extends Omit<Seed, 'rank'> {
  rating: number | null;
  finishedAt: number;
  read: boolean;
  excluded: boolean;
}

function readingGroups(rows: ReadingRow[]): number[] {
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

    const { full, main, bare } = workTitleParts(row.title);
    if (!full) continue;
    for (const author of distinctAuthorTokens(row.authors)) {
      const fullKey = JSON.stringify([author, full]);
      const exact = byFullTitle.get(fullKey);
      if (exact === undefined) byFullTitle.set(fullKey, index);
      else link(index, exact);

      const mainKey = JSON.stringify([author, main]);
      const matches = byMainTitle.get(mainKey) ?? { pending: [] };
      // Only a bare title can connect editions that carry different subtitles.
      if (matches.bare !== undefined) link(index, matches.bare);
      else if (bare) {
        matches.bare = index;
        for (const other of matches.pending) link(index, other);
        matches.pending = [];
      } else matches.pending.push(index);
      byMainTitle.set(mainKey, matches);
    }
  }
  return parents.map((_, index) => root(index));
}

function collectCandidates(rows: ReadingRow[]): SeedCandidate[] {
  const groups = readingGroups(rows);
  const works = new Map<number, SeedCandidate>();

  for (const [index, row] of rows.entries()) {
    const { title, authors, seriesName, audibleId, status, rating } = row;
    const finishedAt = row.finishedAt?.getTime() ?? UNFINISHED_TIMESTAMP;
    const read = status === 'read';
    const excluded = status === 'abandoned' || (rating !== null && EXCLUDED_RATINGS.has(rating));
    const group = groups[index];
    const work = works.get(group);

    if (!work) {
      works.set(group, { title, authors, seriesName, audibleId, rating, finishedAt, read, excluded });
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
    if (rating !== null && (work.rating === null || rating > work.rating)) work.rating = rating;
    work.finishedAt = Math.max(work.finishedAt, finishedAt);
    work.read ||= read;
    work.excluded ||= excluded;
  }

  return [...works.values()].filter((work) => !work.excluded && (work.read || preferredRating(work.rating) > 0));
}

function preferredRating(rating: number | null): number {
  return rating === TOP_SEED_RATING || rating === HIGH_SEED_RATING ? rating : 0;
}

function distinctAuthorTokens(authors: string[]): string[] {
  return [...new Set(authors.map(authorToken).filter(Boolean))];
}

export function selectSeeds(rows: ReadingRow[]): Seed[] {
  const candidates = collectCandidates(rows).sort((a, b) => preferredRating(b.rating) - preferredRating(a.rating) || b.finishedAt - a.finishedAt);
  const rated = candidates.filter(({ rating }) => rating !== null);
  const unrated = candidates.filter(({ rating }) => rating === null);
  const ordered: SeedCandidate[] = [];
  for (let index = 0; index < Math.max(rated.length, unrated.length); index++) {
    if (rated[index]) ordered.push(rated[index]);
    if (unrated[index]) ordered.push(unrated[index]);
  }

  return ordered.map(({ title, authors, seriesName, audibleId }, rank) => ({
    title,
    authors,
    seriesName,
    audibleId,
    rank,
  }));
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
