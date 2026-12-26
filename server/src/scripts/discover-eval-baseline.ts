/**
 * DELETE once ranking v2 is accepted. The Discover ranking as it was on 13 December 2026, frozen with its own constants
 * so that tuning the current one cannot move it. Only the offline check uses it. The filters are shared, since v2 keeps them.
 */
import { inStartedSeries, isShowable, primarySeries } from '../modules/recommendations/pipeline/pick-filter';
import { knownBooks, readingGroups, withinSeedCaps, type ReadingRow, type Seed } from '../modules/recommendations/pipeline/seed-selection';
import { seedVoices } from '../modules/recommendations/pipeline/seed-voices';
import { authorToken, sameWork } from '../modules/recommendations/pipeline/work-identity';
import type { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';

const MAX_SEEDS = 20;
const SIMILAR_LIMIT = 20;
const MAX_SEED_MATCH_ATTEMPTS = 40;
const VOTE_WEIGHT_DECAY = 0.1;
const FIRST_SERIES_INDEX = '1';
const EXCLUDED_TITLE_PATTERN =
  /\b(?:(?<!\b(?:as|now)\s+)dramati[sz](?:ed|ations?)|bbc\s+radio(?!\s+\d(?:['’]s)?\s+book\b)|(?:full-cast|radio)\s+dramas?|box(?:ed)?[\s-]*sets?|omnibus|complete\s+(?:series|trilogy|saga)|(?:books|volumes)\s+\d+\s*(?:[-–—&]|to|through|and)\s*\d+|part\s+\d+\s+of\s+\d+)\b|\(\s*\d+\s+of\s+\d+\s*\)/i;

interface Vote {
  seed: Seed;
  position: number;
  voice?: Seed;
}

interface SeedList {
  seed: Seed;
  match: DiscoverTitle;
  similar: DiscoverTitle[];
}

export interface BaselinePick {
  title: DiscoverTitle;
  score: number;
}

export interface BaselineResult {
  /** Best first. */
  picks: BaselinePick[];
  /** Every title any seed's list held, before filtering. */
  suggestions: DiscoverTitle[];
}

const preferredRating = (rating: number | null) => (rating === 4 || rating === 5 ? rating : 0);

function selectSeeds(rows: ReadingRow[]): Seed[] {
  const groups = readingGroups(rows);
  const works = new Map<
    number,
    Pick<ReadingRow, 'title' | 'authors' | 'seriesName' | 'audibleId' | 'rating'> & { at: number; read: boolean; excluded: boolean }
  >();
  for (const [index, { title, authors, seriesName, audibleId, status, rating, finishedAt }] of rows.entries()) {
    const at = finishedAt?.getTime() ?? Number.MIN_SAFE_INTEGER;
    const read = status === 'read';
    const excluded = status === 'abandoned' || rating === 1 || rating === 2;
    const work = works.get(groups[index]);
    if (!work) {
      works.set(groups[index], { title, authors, seriesName, audibleId, rating, at, read, excluded });
      continue;
    }

    const proper = !EXCLUDED_TITLE_PATTERN.test(title);
    const currentProper = !EXCLUDED_TITLE_PATTERN.test(work.title);
    if (proper && !currentProper) {
      work.title = title;
      work.authors = authors;
      work.seriesName = seriesName ?? work.seriesName;
      work.audibleId = audibleId;
    } else if (proper === currentProper) {
      work.audibleId ??= audibleId;
    }
    if (rating !== null && (work.rating === null || rating > work.rating)) work.rating = rating;
    work.at = Math.max(work.at, at);
    work.read ||= read;
    work.excluded ||= excluded;
  }

  const candidates = [...works.values()]
    .filter((work) => !work.excluded && (work.read || preferredRating(work.rating) > 0))
    .sort((a, b) => preferredRating(b.rating) - preferredRating(a.rating) || b.at - a.at);
  const rated = candidates.filter(({ rating }) => rating !== null);
  const unrated = candidates.filter(({ rating }) => rating === null);
  const ordered: typeof candidates = [];
  for (let index = 0; index < Math.max(rated.length, unrated.length); index++) {
    if (rated[index]) ordered.push(rated[index]);
    if (unrated[index]) ordered.push(unrated[index]);
  }
  // Each seed is a unit of its own here, because this ranking knew series only through Audible.
  return ordered.map(({ title, authors, seriesName, audibleId }, rank) => ({
    title,
    authors,
    seriesName,
    audibleId,
    rank,
    unit: rank,
    weight: 1,
    lukewarm: false,
  }));
}

function voteWeight({ seed, position }: Vote): number {
  return (1 / (1 + VOTE_WEIGHT_DECAY * seed.rank)) * (1 / (1 + VOTE_WEIGHT_DECAY * position));
}

function pickScore(votes: Vote[]): number {
  const bySeed = new Map<number, { voice: number; total: number }>();
  for (const vote of votes) {
    const entry = bySeed.get(vote.seed.rank) ?? { voice: (vote.voice ?? vote.seed).rank, total: 0 };
    entry.total += voteWeight(vote);
    bySeed.set(vote.seed.rank, entry);
  }
  const byVoice = new Map<number, number>();
  for (const { voice, total } of bySeed.values()) byVoice.set(voice, Math.max(total, byVoice.get(voice) ?? 0));
  return [...byVoice.values()].reduce((score, total) => score + total, 0);
}

export async function baselineRanking(
  rows: ReadingRow[],
  titles: Pick<DiscoverTitlesService, 'matchSeed' | 'similarTo' | 'firstInSeries'>,
  domain: string,
): Promise<BaselineResult> {
  const lists: SeedList[] = [];
  const startedSeriesAsins = new Set<string>();
  const languages = new Set<string>();
  let unavailable = false;
  const skip = (error: unknown) => {
    if (!(error instanceof DiscoverSourceError)) throw error;
    const down = error.scope === 'source';
    if (down && (error.throttled || unavailable)) throw error;
    unavailable = down;
  };

  let attempts = 0;
  for (const candidate of selectSeeds(rows)) {
    if (lists.length === MAX_SEEDS || attempts === MAX_SEED_MATCH_ATTEMPTS) break;
    if (!withinSeedCaps({ seed: candidate }, lists)) continue;
    try {
      let match: DiscoverTitle | null = null;
      if (candidate.title.trim()) {
        attempts++;
        match = await titles.matchSeed(candidate, domain);
      }
      if (!match) {
        unavailable = false;
        continue;
      }
      const { asin } = match;
      if (lists.some((list) => list.match.asin === asin) || !withinSeedCaps({ seed: candidate, match }, lists)) continue;
      const similar = (await titles.similarTo(asin, domain)).slice(0, SIMILAR_LIMIT);
      unavailable = false;
      lists.push({ seed: { ...candidate, rank: lists.length, unit: lists.length }, match, similar });
      const series = primarySeries(match);
      if (series?.asin) startedSeriesAsins.add(series.asin);
      if (match.language !== null) languages.add(match.language);
    } catch (error) {
      skip(error);
    }
  }

  const known = knownBooks(rows);
  const knownAsins = new Set(known.works.flatMap(({ audibleId }) => audibleId ?? []));
  const started = (title: DiscoverTitle) => inStartedSeries(title, known, startedSeriesAsins);
  const firstBooks = new Map<string, DiscoverTitle>();
  const askedSeries = new Set<string>();
  const failedSeries = new Set<string>();
  for (const suggestion of lists.flatMap(({ similar }) => similar)) {
    const series = primarySeries(suggestion);
    if (!series?.asin || series.index === FIRST_SERIES_INDEX || started(suggestion)) continue;
    if (askedSeries.has(series.asin)) continue;
    askedSeries.add(series.asin);
    try {
      const entries = await titles.firstInSeries(series.asin, domain);
      unavailable = false;
      const first = entries.filter((title) => !title.collection && isShowable(title, languages)).sort((a, b) => b.ratingCount - a.ratingCount)[0];
      if (first) firstBooks.set(series.asin, first);
    } catch (error) {
      skip(error);
      failedSeries.add(series.asin);
    }
  }

  const excluded = (suggestion: DiscoverTitle, title: DiscoverTitle) =>
    knownAsins.has(suggestion.asin) ||
    knownAsins.has(title.asin) ||
    known.works.some((work) => title.authors.some(authorToken) && sameWork(title, work)) ||
    started(suggestion) ||
    (title !== suggestion && started(title)) ||
    !isShowable(title, languages);

  const voices = seedVoices(lists);
  const picks: { title: DiscoverTitle; votes: Vote[] }[] = [];
  const byAsin = new Map<string, (typeof picks)[number]>();
  for (const { seed, similar } of lists) {
    const voice = voices.get(seed.rank);
    for (const [position, suggestion] of similar.entries()) {
      if (suggestion.collection) continue;
      const series = primarySeries(suggestion);
      const title = !series || series.index === FIRST_SERIES_INDEX ? suggestion : series.asin ? firstBooks.get(series.asin) : undefined;
      if (!title || failedSeries.has(series?.asin ?? '') || excluded(suggestion, title)) continue;
      let pick = byAsin.get(title.asin) ?? picks.find((candidate) => sameWork(candidate.title, title));
      if (!pick) picks.push((pick = { title, votes: [] }));
      byAsin.set(title.asin, pick);
      pick.votes.push(voice && voice !== seed ? { seed, position, voice } : { seed, position });
    }
  }

  return {
    picks: picks
      .map(({ title, votes }) => ({ title, score: pickScore(votes) }))
      .sort((a, b) => b.score - a.score || b.title.ratingCount - a.title.ratingCount || a.title.title.localeCompare(b.title.title)),
    suggestions: lists.flatMap(({ similar }) => similar),
  };
}
