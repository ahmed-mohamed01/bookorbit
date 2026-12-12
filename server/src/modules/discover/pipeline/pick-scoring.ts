import type { DiscoverItem, DiscoverSection } from '@bookorbit/types';

import {
  BECAUSE_POSITION_LIMIT,
  FIRST_SERIES_INDEX,
  MAX_BECAUSE_SECTIONS,
  MAX_FOR_YOU_PER_AUTHOR,
  MAX_PICKS_PER_SECTION,
  MIN_BECAUSE_PICKS,
  MIN_FOR_YOU_PICKS,
  SINGLE_SEED_POSITION_LIMIT,
  VOTE_WEIGHT_DECAY,
} from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { primarySeries } from './pick-filter';
import type { Seed } from './seed-selection';
import { seedVoices } from './seed-voices';
import { authorToken, sameWork, seriesToken, shownTitle, workKey } from './work-identity';

export interface SeedList {
  seed: Seed;
  match: DiscoverTitle;
  similar: DiscoverTitle[];
}

export interface Vote {
  seed: Seed;
  position: number;
  voice?: Seed;
}

export interface Pick {
  title: DiscoverTitle;
  votes: Vote[];
  score: number;
}

export type BuiltItem = Omit<DiscoverItem, 'ebook' | 'audiobook'>;
export interface BuiltSection extends Omit<DiscoverSection, 'items'> {
  items: BuiltItem[];
}

function voteWeight({ seed, position }: Vote): number {
  return (1 / (1 + VOTE_WEIGHT_DECAY * seed.rank)) * (1 / (1 + VOTE_WEIGHT_DECAY * position));
}

function pickScore(votes: Vote[]): number {
  const bySeed = new Map<number, { voice: number; total: number }>();
  for (const vote of votes) {
    const rank = vote.seed.rank;
    const entry = bySeed.get(rank) ?? { voice: (vote.voice ?? vote.seed).rank, total: 0 };
    entry.total += voteWeight(vote);
    bySeed.set(rank, entry);
  }

  const byVoice = new Map<number, number>();
  for (const { voice, total } of bySeed.values()) {
    byVoice.set(voice, Math.max(total, byVoice.get(voice) ?? 0));
  }
  return [...byVoice.values()].reduce((score, total) => score + total, 0);
}

function firstBook(title: DiscoverTitle, firstBooks: ReadonlyMap<string, DiscoverTitle>): DiscoverTitle | undefined {
  const series = primarySeries(title);
  if (!series || series.index === FIRST_SERIES_INDEX) return title;
  return series.asin ? firstBooks.get(series.asin) : undefined;
}

export function collectPicks(
  lists: SeedList[],
  firstBooks: ReadonlyMap<string, DiscoverTitle>,
  exclude: (title: DiscoverTitle, suggestion: DiscoverTitle) => boolean,
  onMissingFirst?: (suggestion: DiscoverTitle) => void,
): Pick[] {
  const picks: Pick[] = [];
  const byAsin = new Map<string, Pick>();
  const voices = seedVoices(lists);

  for (const { seed, similar } of lists) {
    const voice = voices.get(seed.rank);
    for (const [position, suggestion] of similar.entries()) {
      const title = firstBook(suggestion, firstBooks);
      if (!title) {
        onMissingFirst?.(suggestion);
        continue;
      }
      if (exclude(title, suggestion)) continue;

      let pick = byAsin.get(title.asin) ?? picks.find((candidate) => sameWork(candidate.title, title));
      if (!pick) {
        pick = { title, votes: [], score: 0 };
        picks.push(pick);
      }
      byAsin.set(title.asin, pick);
      pick.votes.push(voice && voice !== seed ? { seed, position, voice } : { seed, position });
    }
  }

  return picks.map((pick) => ({ ...pick, score: pickScore(pick.votes) }));
}

interface RankedPick extends Pick {
  bestVotes: Map<number, Vote>;
  strongest: Vote;
  voiceCount: number;
  bestPosition: number;
}

function rankPick(pick: Pick, voices: ReadonlyMap<number, Seed>): RankedPick | undefined {
  const bestVotes = new Map<number, Vote>();
  const votingVoices = new Set<number>();
  let strongest: Vote | undefined;
  let bestPosition = Infinity;
  for (const vote of pick.votes) {
    const { seed, position } = vote;
    const best = bestVotes.get(seed.rank);
    if (!best || position < best.position) bestVotes.set(seed.rank, vote);
    votingVoices.add((voices.get(seed.rank) ?? seed).rank);
    bestPosition = Math.min(bestPosition, position);
    if (
      !strongest ||
      voteWeight(vote) > voteWeight(strongest) ||
      (voteWeight(vote) === voteWeight(strongest) && vote.seed.rank < strongest.seed.rank)
    ) {
      strongest = vote;
    }
  }
  return strongest && { ...pick, bestVotes, strongest, voiceCount: votingVoices.size, bestPosition };
}

function withinAuthorCap(title: DiscoverTitle, counts: Map<string, number>): boolean {
  const authors = new Set(title.authors.map(authorToken).filter(Boolean));
  if ([...authors].some((author) => (counts.get(author) ?? 0) >= MAX_FOR_YOU_PER_AUTHOR)) return false;
  for (const author of authors) counts.set(author, (counts.get(author) ?? 0) + 1);
  return true;
}

function pickForYou(ranked: RankedPick[]): RankedPick[] {
  const selected: RankedPick[] = [];
  const authorCounts = new Map<string, number>();
  const seenSeries = new Set<string>();
  const seenSeriesAsins = new Set<string>();

  for (const pick of ranked) {
    if (pick.voiceCount === 1 && pick.bestPosition >= SINGLE_SEED_POSITION_LIMIT) continue;

    const series = primarySeries(pick.title);
    const seriesName = seriesToken(series?.name ?? '');
    if (seenSeries.has(seriesName) || (series?.asin && seenSeriesAsins.has(series.asin))) continue;

    if (!withinAuthorCap(pick.title, authorCounts)) continue;

    selected.push(pick);
    if (selected.length === MAX_PICKS_PER_SECTION) break;
    if (seriesName) seenSeries.add(seriesName);
    if (series?.asin) seenSeriesAsins.add(series.asin);
  }

  return selected.length >= MIN_FOR_YOU_PICKS ? selected : [];
}

function buildItem({ title, voiceCount }: RankedPick, seedTitle: string): BuiltItem {
  const series = primarySeries(title);
  return {
    workKey: workKey(title),
    title: shownTitle(title.title),
    subtitle: title.subtitle,
    authors: title.authors,
    seriesName: series?.name ?? null,
    seriesIndex: series?.index ?? null,
    coverUrl: title.coverUrl,
    year: title.year,
    description: title.description,
    audibleId: title.asin,
    isbn13: null,
    language: title.language,
    reason: { kind: 'seeds', seedTitle: shownTitle(seedTitle), otherSeedCount: voiceCount - 1 },
  };
}

function becauseSections(remaining: RankedPick[], lists: SeedList[], voices: ReadonlyMap<number, Seed>): BuiltSection[] {
  const sections: BuiltSection[] = [];
  const shownVoices = new Set<number>();
  for (const { seed, match } of [...lists].sort((a, b) => a.seed.rank - b.seed.rank)) {
    const voice = voices.get(seed.rank) ?? seed;
    if (shownVoices.has(voice.rank)) continue;
    const matches = remaining.flatMap((pick) => {
      const vote = pick.bestVotes.get(seed.rank);
      return vote && vote.position < BECAUSE_POSITION_LIMIT ? [{ pick, position: vote.position }] : [];
    });
    if (matches.length < MIN_BECAUSE_PICKS) continue;

    const authorCounts = new Map<string, number>();
    const items = matches
      .sort((a, b) => a.position - b.position)
      .filter(({ pick }) => withinAuthorCap(pick.title, authorCounts))
      .map(({ pick }) => buildItem(pick, match.title));
    if (items.length < MIN_BECAUSE_PICKS) continue;

    sections.push({ id: `because:${workKey(seed)}`, kind: 'because_you_read', title: `Because you read ${shownTitle(match.title)}`, items });
    shownVoices.add(voice.rank);
    if (sections.length === MAX_BECAUSE_SECTIONS) break;
  }
  return sections;
}

export function buildSections(picks: Pick[], lists: SeedList[]): BuiltSection[] {
  const voices = seedVoices(lists);
  const ranked = picks
    .flatMap((pick) => rankPick(pick, voices) ?? [])
    .sort((a, b) => b.score - a.score || b.title.ratingCount - a.title.ratingCount || a.title.title.localeCompare(b.title.title));

  const forYou = pickForYou(ranked);
  const shown = new Set(forYou);
  const because = becauseSections(
    ranked.filter((pick) => !shown.has(pick)),
    lists,
    voices,
  );
  if (!forYou.length) return because;

  const matchedTitles = new Map(lists.map(({ seed, match }) => [seed.rank, match.title]));
  const items = forYou.map((pick) => {
    const seed = pick.strongest.seed;
    return buildItem(pick, matchedTitles.get(seed.rank) ?? seed.title);
  });
  return [{ id: 'for_you', kind: 'for_you', title: 'For you', items }, ...because];
}
