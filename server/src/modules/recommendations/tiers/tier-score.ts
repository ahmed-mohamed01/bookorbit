import { SEED_WEIGHTS } from '../discover.constants';
import { voteWeight } from '../pipeline/score';
import type { TierData, TierSeries } from './tier-data';
import { TIER_VALUES } from './tier-data';

const MIN_SHARED_PROFILE = 3;
const MIN_SERIES_LISTS = 8;
const MIN_AGREEING_HIGH = 3;
const FULL_TIER_VOTE = voteWeight(SEED_WEIGHTS.ratedFive, 0);
const FULL_SUPPORT_READERS = 15;
const FULL_SCORE_MARGIN = 0.2;

export interface TierProfileEntry {
  column: number;
  verdict: number;
}

type Normalizer = (value: number) => number;

function normalizer(values: number[]): Normalizer {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
  return (value) => (value - mean) / Math.max(0.15, sd);
}

export interface TierStats {
  series: TierSeries[];
  counts: Uint32Array;
  bases: Float64Array;
  lists: { ratings: Uint8Array; z: Normalizer }[];
}

export function tierStats(data: TierData): TierStats {
  const counts = new Uint32Array(data.series.length);
  const bases = new Float64Array(data.series.length);
  const lists = data.lists.map((ratings) => {
    const values: number[] = [];
    for (const code of ratings) if (code) values.push(TIER_VALUES[code]);
    const z = normalizer(values);
    for (let column = 0; column < ratings.length; column++) {
      const code = ratings[column];
      if (!code) continue;
      counts[column]++;
      bases[column] += z(TIER_VALUES[code]);
    }
    return { ratings, z };
  });
  for (let column = 0; column < bases.length; column++) bases[column] /= counts[column] + 5;
  return { series: data.series, counts, bases, lists };
}

export interface TierSuggestion {
  series: TierSeries;
  score: number;
  base: number;
  agreeingHigh: number;
  reason?: { columns: [number, number]; count: number };
}

export function tierEvidenceWeight({ agreeingHigh, score, base }: Pick<TierSuggestion, 'agreeingHigh' | 'score' | 'base'>): number {
  const support = Math.min(1, agreeingHigh / FULL_SUPPORT_READERS);
  const margin = Math.min(1, (score - base) / FULL_SCORE_MARGIN);
  return FULL_TIER_VOTE * support * margin;
}

type AgreeingReader = TierStats['lists'][number] & { weight: number };

function rankedHighly(code: number): boolean {
  return code === 1 || code === 2;
}

function reasonFor(agreeing: AgreeingReader[], profile: TierProfileEntry[]): TierSuggestion['reason'] {
  for (const [index, first] of profile.entries()) {
    const readers = agreeing.filter(({ ratings }) => rankedHighly(ratings[first.column]));
    if (readers.length < MIN_AGREEING_HIGH) continue;
    for (let j = index + 1; j < profile.length; j++) {
      const second = profile[j];
      const count = readers.filter(({ ratings }) => rankedHighly(ratings[second.column])).length;
      if (count >= MIN_AGREEING_HIGH) return { columns: [first.column, second.column], count };
    }
  }
  return undefined;
}

export function scoreTiers(stats: TierStats, profile: TierProfileEntry[], excluded: ReadonlySet<number>, limit = 15) {
  const result = { matchedRatedSeries: profile.length, agreeingReaders: 0, suggestions: [] as TierSuggestion[] };
  if (profile.length < MIN_SHARED_PROFILE) return result;
  const mine = normalizer(profile.map(({ verdict }) => (verdict + 1) / 2));
  const centered = profile.map(({ column, verdict }) => ({ column, value: mine((verdict + 1) / 2) - stats.bases[column] }));
  const agreeing: AgreeingReader[] = [];
  const sums = new Float64Array(stats.series.length);
  const weights = new Float64Array(stats.series.length);
  const high = new Uint32Array(stats.series.length);

  for (const list of stats.lists) {
    let shared = 0;
    let agreement = 0;
    for (const { column, value } of centered) {
      const code = list.ratings[column];
      if (!code) continue;
      shared++;
      agreement += value * (list.z(TIER_VALUES[code]) - stats.bases[column]);
    }
    const weight = agreement / (shared + 20);
    if (weight <= 0) continue;
    agreeing.push({ ...list, weight });
    for (let column = 0; column < list.ratings.length; column++) {
      const code = list.ratings[column];
      if (!code || excluded.has(column) || stats.counts[column] < MIN_SERIES_LISTS) continue;
      sums[column] += weight * (list.z(TIER_VALUES[code]) - stats.bases[column]);
      weights[column] += weight;
      if (rankedHighly(code)) high[column]++;
    }
  }

  const ranked = stats.series
    .flatMap((series, column) => {
      const base = stats.bases[column];
      const score = base + sums[column] / (weights[column] + 1);
      return high[column] >= MIN_AGREEING_HIGH && score > base ? [{ series, column, score, base, agreeingHigh: high[column] }] : [];
    })
    .sort((a, b) => b.score - a.score || a.series.id.localeCompare(b.series.id))
    .slice(0, limit);
  const anchors = [...profile].sort((a, b) => b.verdict - a.verdict || a.column - b.column);
  return {
    ...result,
    agreeingReaders: agreeing.length,
    suggestions: ranked.map(({ column, ...suggestion }): TierSuggestion => {
      const reason = reasonFor(
        agreeing.filter(({ ratings }) => rankedHighly(ratings[column])),
        anchors,
      );
      return { ...suggestion, ...(reason ? { reason } : {}) };
    }),
  };
}
