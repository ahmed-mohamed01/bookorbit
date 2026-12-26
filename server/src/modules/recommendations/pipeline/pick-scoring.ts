import type {
  DiscoverAwardMention,
  DiscoverItem,
  DiscoverLane,
  RecommendationReason,
  DiscoverSection,
  DiscoverSignal,
  DiscoverSource,
} from '@bookorbit/types';

import {
  AWARD_WEIGHTS,
  BECAUSE_POSITION_LIMIT,
  FIRST_SERIES_INDEX,
  GOODREADS_VOTE_WEIGHT,
  VOTE_AGREEMENT_WEIGHT,
  BECAUSE_FINISHED_DAYS,
  DAY_MS,
  MAX_LANE_PICKS,
  MIN_LANE_PICKS,
  MIN_LANE_SCORE,
  NONFICTION_PERSONAL_MIN,
  NONFICTION_WEIGHTS,
  MAX_FOR_YOU_PER_AUTHOR,
  MAX_PICKS_PER_SECTION,
  MAX_SIGNALS,
  MIN_BECAUSE_PICKS,
  MIN_CURATED_WITHOUT_VOTES,
  MIN_FOR_YOU_PICKS,
  MIN_FOR_YOU_SCORE,
  MIN_SIGNAL_PART,
  SINGLE_SEED_POSITION_LIMIT,
} from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { bookLane, type LaneFit } from './genre-lane';
import { primarySeries } from './pick-filter';
import { curatedPart, partPoints, ratingPart, similarPart, totalScore, voteWeight, type ScoreParts } from './score';
import type { Seed } from './seed-selection';
import { seedVoices } from './seed-voices';
import { authorToken, sameWork, seriesToken, shownTitle, shownWorkKey, workKey, type WorkRef } from './work-identity';

export interface SeedList {
  seed: Seed;
  match: DiscoverTitle;
  similar: DiscoverTitle[];
}

export interface Vote {
  seed: Seed;
  position: number;
  voice?: Seed;
  source?: VoteSource;
}

type VoteSource = Extract<DiscoverSource, 'audible' | 'goodreads'>;

export interface ListMention {
  list: string;
  title: string;
  weight: number;
  year: number | null;
  result: 'winner' | 'nominee' | null;
  lane: DiscoverLane | null;
}

export interface Candidate {
  title: DiscoverTitle;
  votes: Vote[];
  /** Places in the lists of books the reader disliked. */
  against: Vote[];
  item?: BuiltItem;
  needsMatch?: true;
}

export interface Pick extends Candidate {
  score: number;
  parts: ScoreParts;
  lane: DiscoverLane | null;
  awards: DiscoverAwardMention[];
  mentions?: ListMention[];
  laneScore?: number;
  exposure?: number;
}

export interface ScoreContext {
  lanes: LaneFit;
  mentions?: (work: WorkRef) => ListMention[];
  nonfictionFinished?: number;
  year?: number;
  awards: (work: WorkRef) => DiscoverAwardMention[];
  /** Below 1 for a pick by an author the reader turned down. */
  authorPenalty: (title: DiscoverTitle) => number;
  /** Below 1 for a pick shown for days without being taken up. */
  exposure?: (title: DiscoverTitle) => number;
}

export type SeedWork = WorkRef & { audibleId: string | null };
type BuiltSignal = DiscoverSignal | (Extract<DiscoverSignal, { kind: 'seeds' }> & { source: 'goodreads' });

export type BuiltItem = Omit<DiscoverItem, 'ebook' | 'audiobook' | 'reason' | 'awards' | 'signals'> & {
  reason: RecommendationReason;
  signals?: BuiltSignal[];
  /** The reader's own book that the reason names, for checking whether they may still see it. Never sent. */
  seed?: SeedWork;
  goodreads?: true;
  goodreadsSeed?: SeedWork;
  voteSources?: VoteSource[];
  /** The lists that named it, for a row whose books no reader votes put there. Never sent. */
  listSources?: DiscoverSource[];
};
export interface BuiltSection extends Omit<DiscoverSection, 'items'> {
  items: BuiltItem[];
}

function voteValue({ seed, position, source }: Vote): number {
  return voteWeight(seed.weight, position) * (source === 'goodreads' ? GOODREADS_VOTE_WEIGHT : 1);
}

function strongestBySource(votes: Vote[], unit: (vote: Vote) => number): number[] {
  const best = new Map<number, { audible: number; goodreads: number }>();
  for (const vote of votes) {
    const key = unit(vote);
    const scores = best.get(key) ?? { audible: 0, goodreads: 0 };
    const source = vote.source ?? 'audible';
    scores[source] = Math.max(Math.abs(voteValue(vote)), scores[source]);
    best.set(key, scores);
  }
  return [...best.values()].map(({ audible, goodreads }) => Math.max(audible, goodreads) + VOTE_AGREEMENT_WEIGHT * Math.min(audible, goodreads));
}

/** An award counts once, however many years a book was listed. */
function awardWeights(awards: DiscoverAwardMention[]) {
  return awards.map(({ awardId, result }) => ({ list: awardId, weight: AWARD_WEIGHTS[result] }));
}

export function scorePicks(candidates: Candidate[], context: ScoreContext): Pick[] {
  return candidates.map((candidate) => {
    const { title, votes, against } = candidate;
    const mentions = context.mentions?.(title) ?? [];
    const lane = bookLane(
      title,
      mentions.map(({ lane }) => lane),
    );
    const awards = context.awards(title);
    const parts: ScoreParts = {
      similar: similarPart(
        strongestBySource(votes, ({ voice, seed }) => (voice ?? seed).rank),
        strongestBySource(against, ({ seed }) => seed.unit).map((value) => -value),
      ),
      genre: context.lanes.part(lane),
      rating: ratingPart(title.rating, title.ratingCount),
      curated: curatedPart([...awardWeights(awards), ...mentions]),
    };
    const exposure = context.exposure?.(title) ?? 1;
    const author = context.authorPenalty(title);
    const score = totalScore(parts, { exposure, author });
    const recent = title.year !== null && context.year !== undefined && title.year >= context.year - 3 && title.year <= context.year;
    const laneScore =
      lane === 'nonfiction' && (context.nonfictionFinished ?? 0) < NONFICTION_PERSONAL_MIN
        ? 100 *
          (NONFICTION_WEIGHTS.curated * parts.curated + NONFICTION_WEIGHTS.rating * parts.rating + NONFICTION_WEIGHTS.recent * Number(recent)) *
          exposure *
          author
        : score;
    return { ...candidate, lane, awards, parts, score, laneScore, mentions, exposure };
  });
}

/** Best first, with every tie settled, so the same reading always gives the same page. */
export function comparePicks(a: Pick, b: Pick): number {
  return (
    b.score - a.score ||
    b.title.ratingCount - a.title.ratingCount ||
    a.title.title.localeCompare(b.title.title, 'en') ||
    a.title.asin.localeCompare(b.title.asin, 'en')
  );
}

function firstBook(title: DiscoverTitle, firstBooks: ReadonlyMap<string, DiscoverTitle>): DiscoverTitle | undefined {
  const series = primarySeries(title);
  if (!series || (series.index === FIRST_SERIES_INDEX && !title.placeholder)) return title;
  return (series.asin ? firstBooks.get(series.asin) : undefined) ?? (series.opens ? title : undefined);
}

export function collectPicks(
  lists: SeedList[],
  firstBooks: ReadonlyMap<string, DiscoverTitle>,
  exclude: (title: DiscoverTitle, suggestion: DiscoverTitle) => boolean,
  onMissingFirst?: (suggestion: DiscoverTitle) => void,
  disliked: SeedList[] = [],
  onVote?: (suggestion: DiscoverTitle, candidate: Candidate) => void,
): Candidate[] {
  const picks: Candidate[] = [];
  const byAsin = new Map<string, Candidate>();
  const existing = (title: DiscoverTitle) => byAsin.get(title.asin) ?? picks.find((candidate) => sameWork(candidate.title, title));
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

      let pick = existing(title);
      if (!pick) {
        pick = { title, votes: [], against: [] };
        picks.push(pick);
      }
      byAsin.set(title.asin, pick);
      onVote?.(suggestion, pick);
      pick.votes.push(voice && voice !== seed ? { seed, position, voice } : { seed, position });
    }
  }

  for (const { seed, similar } of disliked) {
    for (const [position, suggestion] of similar.entries()) {
      const title = firstBook(suggestion, firstBooks);
      if (title) existing(title)?.against.push({ seed, position });
    }
  }
  return picks;
}

interface RankedPick extends Pick {
  bestVotes: Map<number, Vote>;
  strongest?: Vote;
  voiceCount: number;
  bestPosition: number;
}

function rankPick(pick: Pick, voices: ReadonlyMap<number, Seed>): RankedPick {
  const bestVotes = new Map<number, Vote>();
  const votingVoices = new Set<number>();
  let strongest: Vote | undefined;
  let bestPosition = Infinity;
  for (const vote of pick.votes) {
    const { seed, position } = vote;
    const best = bestVotes.get(seed.rank);
    if (!best || voteValue(vote) > voteValue(best)) bestVotes.set(seed.rank, vote);
    votingVoices.add((voices.get(seed.rank) ?? seed).rank);
    bestPosition = Math.min(bestPosition, position);
    if (!strongest || voteValue(vote) > voteValue(strongest) || (voteValue(vote) === voteValue(strongest) && vote.seed.rank < strongest.seed.rank)) {
      strongest = vote;
    }
  }
  return { ...pick, bestVotes, strongest, voiceCount: votingVoices.size, bestPosition };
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
    if (pick.score < MIN_FOR_YOU_SCORE || (pick.parts.similar <= 0 && pick.parts.curated < MIN_CURATED_WITHOUT_VOTES)) continue;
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

/** Only what helped enough to be worth saying, so a middling rating or an unfamiliar genre stays unsaid. */
function buildSignals(
  { title, parts, lane, voiceCount }: RankedPick,
  seedTitle: string | undefined,
  list: Extract<DiscoverSignal, { kind: 'list' }> | undefined,
  lanes: LaneFit,
  goodreads?: { title: string; otherSeedCount: number },
): BuiltSignal[] {
  const points = partPoints(parts);
  const signals: { points: number; signal: BuiltSignal }[] = [];
  if (parts.similar > 0 && seedTitle && seedTitle !== goodreads?.title)
    signals.push({ points: points.similar, signal: { kind: 'seeds', seedTitle, otherSeedCount: voiceCount - 1 } });
  if (goodreads) {
    const signal = { kind: 'seeds' as const, source: 'goodreads' as const, seedTitle: goodreads.title, otherSeedCount: goodreads.otherSeedCount };
    signals.push({ points: points.similar, signal });
  }
  if (list) signals.push({ points: points.curated, signal: list });
  if (title.rating !== null && title.ratingCount > 0 && parts.rating >= MIN_SIGNAL_PART) {
    signals.push({ points: points.rating, signal: { kind: 'rating', source: 'audible', average: title.rating, count: title.ratingCount } });
  }
  if (lane && lane !== 'other' && lanes.weights.get(lane)! > 0 && parts.genre >= MIN_SIGNAL_PART) {
    signals.push({ points: points.genre, signal: { kind: 'genre', lane } });
  }
  const ranked = signals.sort((a, b) => b.points - a.points);
  const selected = ranked.slice(0, MAX_SIGNALS);
  const readers = ranked.find(({ signal }) => 'source' in signal && signal.source === 'goodreads');
  if (readers && !selected.includes(readers)) selected.splice(-1, 1, readers);
  return selected.map(({ signal }) => signal);
}

export function toBuiltItem(title: DiscoverTitle, reason: RecommendationReason, item?: BuiltItem): BuiltItem {
  const series = primarySeries(title);
  return {
    workKey: shownWorkKey(title),
    title: shownTitle(title.title),
    subtitle: title.subtitle,
    authors: title.authors,
    seriesName: series?.name ?? null,
    seriesIndex: series?.index ?? null,
    coverUrl: title.coverUrl ?? item?.coverUrl ?? null,
    year: title.year ?? item?.year ?? null,
    description: title.description ?? item?.description ?? null,
    audibleId: title.asin === item?.workKey ? null : title.asin,
    isbn13: item?.isbn13 ?? null,
    language: title.language,
    reason,
  };
}

function listSignal(pick: RankedPick): Extract<DiscoverSignal, { kind: 'list' }> | undefined {
  const mentions = [
    ...(pick.mentions ?? []),
    ...pick.awards.map(({ awardId, title, year, result }) => ({
      list: awardId,
      title,
      year,
      result,
      weight: AWARD_WEIGHTS[result],
    })),
  ].sort((a, b) => b.weight - a.weight || (b.year ?? 0) - (a.year ?? 0));
  const [first] = mentions;
  return (
    first && {
      kind: 'list',
      listTitle: first.title,
      year: first.year,
      result: first.result,
      otherListCount: new Set(mentions.map(({ list }) => list)).size - 1,
    }
  );
}

function buildItem(pick: RankedPick, source: SeedList | undefined, lanes: LaneFit, lists: ReadonlyMap<number, SeedList>): BuiltItem {
  const readers = pick.votes.filter(({ source }) => source === 'goodreads');
  const best = readers.reduce<Vote | undefined>((best, vote) => (!best || voteValue(vote) > voteValue(best) ? vote : best), undefined);
  const goodreads = best && lists.get(best.seed.rank);
  const seedWork = ({ seed, match }: SeedList): SeedWork => ({ title: seed.title, authors: seed.authors, audibleId: match.asin });
  const seedTitle = source && shownTitle(source.match.title);
  const list = listSignal(pick);
  const reason = seedTitle
    ? { kind: 'seeds' as const, seedTitle, otherSeedCount: pick.voiceCount - 1 }
    : { kind: 'list' as const, listTitle: list?.listTitle ?? '', otherListCount: list?.otherListCount ?? 0 };
  return {
    ...toBuiltItem(pick.title, reason, pick.item),
    signals: buildSignals(
      pick,
      seedTitle,
      list,
      lanes,
      goodreads && {
        title: shownTitle(goodreads.match.title),
        otherSeedCount: new Set(readers.map(({ voice, seed }) => (voice ?? seed).rank)).size - 1,
      },
    ),
    voteSources: [
      ...(pick.votes.some(({ source }) => source !== 'goodreads') ? ['audible' as const] : []),
      ...(goodreads ? ['goodreads' as const] : []),
    ],
    ...(pick.mentions?.length ? { listSources: listSourcesOf(pick.mentions) } : {}),
    ...(goodreads ? { goodreadsSeed: seedWork(goodreads) } : {}),
    ...(pick.mentions?.some(({ list }) => list.startsWith('goodreads-')) ? { goodreads: true as const } : {}),
    ...(source ? { seed: seedWork(source) } : {}),
  };
}

const LIST_ID_SOURCES: [prefix: string, source: DiscoverSource][] = [
  ['npr:', 'npr'],
  ['goodreads-choice:', 'goodreads_choice'],
  ['goodreads-shelf:', 'goodreads_shelf'],
  ['guardian:', 'guardian'],
  ['hardcover', 'hardcover'],
];

function listSourcesOf(mentions: ListMention[]): DiscoverSource[] {
  return LIST_ID_SOURCES.flatMap(([prefix, source]) => (mentions.some(({ list }) => list.startsWith(prefix)) ? [source] : []));
}

function becauseSection(
  remaining: RankedPick[],
  lists: SeedList[],
  lanes: LaneFit,
  now: Date,
  byRank: ReadonlyMap<number, SeedList>,
): BuiltSection | undefined {
  const recent = (seed: Seed) => {
    const age = seed.finishedAt ? now.getTime() - seed.finishedAt.getTime() : Infinity;
    return age >= 0 && age <= BECAUSE_FINISHED_DAYS * DAY_MS;
  };
  const sorted = [...lists].sort(
    (a, b) =>
      Number(recent(b.seed)) - Number(recent(a.seed)) ||
      (recent(b.seed) && recent(a.seed) ? b.seed.finishedAt!.getTime() - a.seed.finishedAt!.getTime() : 0) ||
      a.seed.rank - b.seed.rank,
  );
  for (const source of sorted) {
    const { seed, match } = source;
    if (seed.lukewarm) continue;
    const matches = remaining.flatMap((pick) => {
      const vote = pick.bestVotes.get(seed.rank);
      return vote && vote.position < BECAUSE_POSITION_LIMIT && pick.exposure !== 0 ? [{ pick, vote }] : [];
    });
    const authorCounts = new Map<string, number>();
    const items = matches
      .sort((a, b) => voteValue(b.vote) * (b.pick.exposure ?? 1) - voteValue(a.vote) * (a.pick.exposure ?? 1))
      .filter(({ pick }) => withinAuthorCap(pick.title, authorCounts))
      .map(({ pick }) => buildItem(pick, source, lanes, byRank));
    if (items.length < MIN_BECAUSE_PICKS) continue;

    return {
      id: `because:${workKey(seed)}`,
      kind: 'because_you_read',
      title: `Because you ${recent(seed) ? 'finished' : 'read'} ${shownTitle(match.title)}`,
      items,
    };
  }
  return undefined;
}

const FICTION_LANES = [
  { lane: 'litrpg', title: 'LitRPG & progression' },
  { lane: 'science_fiction', title: 'Science fiction' },
  { lane: 'fantasy', title: 'Fantasy' },
] as const;

export function buildSections(picks: Pick[], lists: SeedList[], lanes: LaneFit, now = new Date(), nonfictionFinished = 0): BuiltSection[] {
  const voices = seedVoices(lists);
  const ranked = picks.map((pick) => rankPick(pick, voices)).sort(comparePicks);
  const byRank = new Map(lists.map((list) => [list.seed.rank, list]));
  const item = (pick: RankedPick) => buildItem(pick, pick.strongest && byRank.get(pick.strongest.seed.rank), lanes, byRank);

  const forYou = pickForYou(ranked);
  const shown = new Set(forYou);
  const remaining = ranked.filter((pick) => !shown.has(pick));
  const fiction = [...FICTION_LANES].sort((a, b) => lanes.part(b.lane) - lanes.part(a.lane));
  const laneRow = (lane: NonNullable<BuiltSection['lane']>, title: string): BuiltSection | undefined => {
    const top = remaining
      .filter(
        (pick) =>
          pick.lane === lane &&
          (pick.laneScore ?? pick.score) >= MIN_LANE_SCORE &&
          (pick.voiceCount !== 1 || pick.bestPosition < SINGLE_SEED_POSITION_LIMIT),
      )
      .sort((a, b) => (b.laneScore ?? b.score) - (a.laneScore ?? a.score) || comparePicks(a, b))
      .slice(0, MAX_LANE_PICKS);
    return top.length >= MIN_LANE_PICKS ? { id: `genre:${lane}`, kind: 'genre', lane, title, items: top.map(item) } : undefined;
  };
  const [first, ...rest] = fiction.flatMap(({ lane, title }) => laneRow(lane, title) ?? []);
  return [
    forYou.length ? { id: 'for_you', kind: 'for_you' as const, title: 'For you', items: forYou.map(item) } : undefined,
    first,
    becauseSection(remaining, lists, lanes, now, byRank),
    laneRow('nonfiction', nonfictionFinished >= NONFICTION_PERSONAL_MIN ? 'Nonfiction for you' : 'Nonfiction from the lists'),
    ...rest,
  ].filter((section): section is BuiltSection => section !== undefined);
}
