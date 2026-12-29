import type { TierEvidence } from '../tiers/tier-suggestions.service';
import type {
  DiscoverAwardMention,
  DiscoverItem,
  DiscoverItemSentiment,
  DiscoverScoreBreakdown,
  DiscoverLane,
  DiscoverMood,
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
  MIN_LIGHTER_PICKS,
  MIN_CURATED_WITHOUT_VOTES,
  MIN_FOR_YOU_PICKS,
  MIN_FOR_YOU_SCORE,
  MIN_SIGNAL_PART,
  SINGLE_SEED_POSITION_LIMIT,
  FEEL_SCORE_WEIGHTS,
} from '../discover.constants';
import { linkedListSignal } from '../lists/list-link';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { bookLane, type LaneFit } from './genre-lane';
import { primarySeries } from './pick-filter';
import { criticPart, receptionPart, shareParts } from './reception';
import { tasteRatingParts } from './taste-rating';
import {
  FEEL_SIGNAL_MIN_PART,
  feelPart,
  feelSimilarity,
  median,
  sharedTraits,
  UNKNOWN_FEEL_PART,
  voteFeelFactor,
  type FeelAnchor,
  type FeelMatch,
  type FeelProfile,
} from './feel';
import { curatedPart, partPoints, ratingPart, similarPart, totalScore, voteWeight, type ScoreParts, type ScoreWeights } from './score';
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
  /**
   * A vote that isn't a place in a "readers also bought" list: a review naming the seed, shared reader lists or
   * "books like" threads. Its value is `weight`, not the place.
   */
  kind?: VoteKind;
  weight?: number;
  /** How much of the vote survives the feel check, 0.35 to 1. Set while scoring. */
  feel?: number;
  /** Who made a comparison. */
  by?: 'critic' | 'reader' | 'publisher';
  reversed?: true;
  /** On a saved list with the reader's books: moves the score, but does not make the pick "like" any of them. */
  storedList?: true;
  /** Shared lists or threads behind a list or thread vote. */
  count?: number;
}

export type VoteKind = 'comparison' | 'lists' | 'threads';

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
  tier?: TierEvidence;
}

export interface Pick extends Candidate {
  score: number;
  feelMatch?: FeelMatch;
  feelProfile?: FeelProfile;
  /** The site rating the rating part was read from, when the reader's scale set it. */
  tasteRating?: { rating: number; count: number };
  parts: ScoreParts;
  lane: DiscoverLane | null;
  awards: DiscoverAwardMention[];
  mentions?: ListMention[];
  laneScore?: number;
  /** The weights it was scored with, when picks are made by taste. */
  weights?: Required<ScoreWeights>;
  /** Only its rating speaks for it, so the page says that. */
  ratingAlone?: true;
}

export interface ScoreContext {
  lanes: LaneFit;
  mentions?: (work: WorkRef) => ListMention[];
  nonfictionFinished?: number;
  year?: number;
  awards: (work: WorkRef) => DiscoverAwardMention[];
  /** Below 1 for a pick by an author the reader turned down. */
  authorPenalty: (title: DiscoverTitle) => number;
  /** Present while ranking by feel is on. */
  feel?: FeelContext;
  /**
   * The pick's site rating on the reader's own scale, from what they thought of books rated like it. Present while
   * ranking by feel is on and enough of the reader's books have a site rating; it then stands in for Audible stars.
   */
  tasteRating?: (work: WorkRef) => { part: number; count: number; rating: number } | undefined;
  /** Saved Audible star shares and critic lean, by book. Present while ranking by feel is on. */
  sentiment?: (title: DiscoverTitle) => DiscoverItemSentiment | undefined;
}

export interface FeelContext {
  anchors: FeelAnchor[];
  profile: (work: WorkRef) => FeelProfile | undefined;
}

export type SeedWork = WorkRef & { audibleId: string | null };
type BuiltSignal = DiscoverSignal | (Extract<DiscoverSignal, { kind: 'seeds' }> & { source: 'goodreads' });

export type BuiltItem = Omit<DiscoverItem, 'ebook' | 'audiobook' | 'reason' | 'awards' | 'signals'> & {
  reason: RecommendationReason;
  tierReasonSeeds?: SeedWork[];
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
  /** The reader's own books that the row's words name, for checking whether they may still see them. Never sent. */
  names?: SeedWork[];
}

export function voteValue({ seed, position, source, kind, weight, feel = 1 }: Vote): number {
  if (kind) return (weight ?? 0) * feel;
  return voteWeight(seed.weight, position) * (source === 'goodreads' ? GOODREADS_VOTE_WEIGHT : 1) * feel;
}

/** One value per seed: its strongest kind of vote, plus a share of every other kind that agrees. */
function strongestBySource(votes: Vote[], unit: (vote: Vote) => number): number[] {
  const best = new Map<number, Map<string, number>>();
  for (const vote of votes) {
    const key = unit(vote);
    const scores = best.get(key) ?? new Map<string, number>();
    const source = vote.kind ?? vote.source ?? 'audible';
    scores.set(source, Math.max(Math.abs(voteValue(vote)), scores.get(source) ?? 0));
    best.set(key, scores);
  }
  return [...best.values()].map((scores) => {
    const [strongest = 0, ...others] = [...scores.values()].sort((a, b) => b - a);
    return strongest + VOTE_AGREEMENT_WEIGHT * others.reduce((total, value) => total + value, 0);
  });
}

/**
 * Feel judged against this build's own spread: profiles from blurbs run alike, so a match counts for what it is
 * beside the typical one. An unknown feel takes the typical part, and a vote as alike as the typical vote keeps all
 * of its value, so books without a profile are neither helped nor hurt.
 */
function feelOf(candidates: Candidate[], feel: FeelContext) {
  const profiles = candidates.map(({ title }) => feel.profile(title));
  const typicalPool = typicalPoolLikeness(profiles, feel.anchors);
  const rows = candidates.map((candidate, index) => {
    const profile = profiles[index];
    const similarities = [...candidate.votes, ...candidate.against].map((vote) => feelSimilarity(feel.profile(vote.seed), profile));
    return { profile, match: feelPart(profile, feel.anchors, typicalPool), similarities };
  });
  const typicalPart = median(rows.flatMap(({ match }) => (match.known ? [match.part] : []))) ?? UNKNOWN_FEEL_PART;
  const typicalVote = median(rows.flatMap(({ similarities }) => similarities.filter((value): value is number => value !== null))) ?? 1;
  return rows.map(({ profile, match, similarities }) => ({
    profile,
    match: match.known ? match : { ...match, part: typicalPart },
    voteFactors: similarities.map((similarity) => voteFeelFactor(similarity, typicalVote)),
  }));
}

const TYPICAL_POOL_SAMPLE = 100;

/** The median likeness between picks and pool books, from a sample of picks with a profile. */
function typicalPoolLikeness(profiles: (FeelProfile | undefined)[], anchors: FeelAnchor[]): number {
  const sample = profiles.filter((profile): profile is FeelProfile => !!profile).slice(0, TYPICAL_POOL_SAMPLE);
  const values = sample.flatMap((profile) => anchors.flatMap(({ profile: other }) => feelSimilarity(profile, other) ?? []));
  return median(values) ?? 0;
}

/** An award counts once, however many years a book was listed. */
function awardWeights(awards: DiscoverAwardMention[]) {
  return awards.map(({ awardId, result }) => ({ list: awardId, weight: AWARD_WEIGHTS[result] }));
}

/** How strongly the reader's books speak for a pick, less those they disliked. */
export function similarOf({ votes, against, tier }: globalThis.Pick<Candidate, 'votes' | 'against' | 'tier'>): number {
  return similarPart(
    [...strongestBySource(votes, ({ voice, seed }) => (voice ?? seed).rank), ...(tier ? [tier.weight] : [])],
    strongestBySource(against, ({ seed }) => seed.unit).map((value) => -value),
  );
}

export function scorePicks(candidates: Candidate[], context: ScoreContext): Pick[] {
  const feel = context.feel ? feelOf(candidates, context.feel) : undefined;
  const tasteRaw = context.tasteRating ? candidates.map(({ title }) => context.tasteRating!(title)) : undefined;
  const tasteParts = tasteRaw && tasteRatingParts(tasteRaw);
  const lanes = candidates.map(({ title }) => {
    const mentions = context.mentions?.(title) ?? [];
    return {
      mentions,
      lane: bookLane(
        title,
        mentions.map(({ lane }) => lane),
      ),
    };
  });
  const sentiments = context.sentiment ? candidates.map(({ title }) => context.sentiment!(title)) : undefined;
  const shares =
    sentiments &&
    shareParts(candidates.map(({ title }, index) => ({ lane: lanes[index].lane, count: title.ratingCount, sentiment: sentiments[index] })));
  return candidates.map((candidate, index) => {
    const { title, votes, against } = candidate;
    const { mentions, lane } = lanes[index];
    const awards = context.awards(title);
    const profile = feel?.[index].profile;
    const feelMatch = feel?.[index].match;
    if (feel) [...votes, ...against].forEach((vote, at) => (vote.feel = feel[index].voteFactors[at]));
    const parts: ScoreParts = {
      similar: similarOf(candidate),
      genre: context.lanes.part(lane),
      rating: receptionPart(tasteParts?.[index] ?? ratingPart(title.rating, title.ratingCount), shares?.[index]),
      curated: curatedPart([...awardWeights(awards), ...mentions]),
      ...(feelMatch ? { feel: feelMatch.part } : {}),
      ...(sentiments || feelMatch ? { critics: criticPart(sentiments?.[index]?.critics) } : {}),
    };
    const author = context.authorPenalty(title);
    const score = totalScore(parts, { author });
    const recent = title.year !== null && context.year !== undefined && title.year >= context.year - 3 && title.year <= context.year;
    const laneScore =
      lane === 'nonfiction' && (context.nonfictionFinished ?? 0) < NONFICTION_PERSONAL_MIN
        ? 100 *
          (NONFICTION_WEIGHTS.curated * parts.curated + NONFICTION_WEIGHTS.rating * parts.rating + NONFICTION_WEIGHTS.recent * Number(recent)) *
          author
        : score;
    return {
      ...candidate,
      lane,
      awards,
      parts,
      score,
      laneScore,
      mentions,
      ...(feelMatch ? { feelMatch } : {}),
      ...(profile ? { feelProfile: profile } : {}),
      ...(tasteParts && tasteRaw![index] ? { tasteRating: { rating: tasteRaw![index]!.rating, count: tasteRaw![index]!.count } } : {}),
    };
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

export interface RankedPick extends Pick {
  bestVotes: Map<number, Vote>;
  strongest?: Vote;
  voiceCount: number;
  bestPosition: number;
}

export function rankPick(pick: Pick, voices: ReadonlyMap<number, Seed>): RankedPick {
  const bestVotes = new Map<number, Vote>();
  const votingVoices = new Set<number>();
  let strongest: Vote | undefined;
  let bestPosition = Infinity;
  for (const vote of pick.votes) {
    if (vote.storedList) continue;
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

export function withinAuthorCap(title: DiscoverTitle, counts: Map<string, number>): boolean {
  const authors = new Set(title.authors.map(authorToken).filter(Boolean));
  if ([...authors].some((author) => (counts.get(author) ?? 0) >= MAX_FOR_YOU_PER_AUTHOR)) return false;
  for (const author of authors) counts.set(author, (counts.get(author) ?? 0) + 1);
  return true;
}

const MMR_LAMBDA = 0.85;
const MMR_SAME_SERIES = 1;
const MMR_SAME_AUTHOR = 0.7;
/** Two picks that owe their place most to the same book of the reader's: a row of twelve "because Primal Hunter" reads as one reason. */
const MMR_SAME_REASON = 0.4;
/** Only the top of the ranking is reordered; the rest can't reach a row of twenty anyway. */
const MMR_POOL = 200;
const MMR_TYPICAL_SAMPLE = 30;

/** Feel closeness counts only above `typical`, the median likeness of the row's top books, so a typical pair or an unknown feel costs nothing. */
function closeness(a: RankedPick, b: RankedPick, typical: number): number {
  const series = seriesToken(primarySeries(a.title)?.name ?? '');
  if (series && series === seriesToken(primarySeries(b.title)?.name ?? '')) return MMR_SAME_SERIES;
  const authors = new Set(a.title.authors.map(authorToken).filter(Boolean));
  if (b.title.authors.some((author) => authors.has(authorToken(author)))) return MMR_SAME_AUTHOR;
  const similarity = feelSimilarity(a.feelProfile, b.feelProfile);
  const feel = similarity === null || typical >= 1 ? 0 : Math.max(0, (similarity - typical) / (1 - typical));
  const sameReason = !!a.strongest && !!b.strongest && a.strongest.seed.unit === b.strongest.seed.unit;
  return Math.max(feel, sameReason ? MMR_SAME_REASON : 0);
}

function typicalLikeness(pool: RankedPick[]): number {
  const top = pool.filter(({ feelProfile }) => feelProfile).slice(0, MMR_TYPICAL_SAMPLE);
  const pairs = top.flatMap((a, i) => top.slice(i + 1).map((b) => feelSimilarity(a.feelProfile, b.feelProfile)));
  return median(pairs.filter((value): value is number => value !== null)) ?? 0;
}

/**
 * Maximal Marginal Relevance: each next pick is the best score less its closeness to what is already chosen, so one
 * series, author or feel can't fill a row. Used only while ranking by feel, when there is a feel to vary.
 */
export function varyByFeel(ranked: RankedPick[], take: number, scoreOf: (pick: RankedPick) => number = ({ score }) => score): RankedPick[] {
  if (!ranked.some(({ parts }) => parts.feel !== undefined)) return ranked;
  const pool = ranked.slice(0, MMR_POOL);
  const typical = typicalLikeness(pool);
  const chosen: RankedPick[] = [];
  const nearest = new Map<RankedPick, number>(pool.map((pick) => [pick, 0]));
  while (chosen.length < Math.min(take, pool.length)) {
    let best: RankedPick | undefined;
    let bestValue = -Infinity;
    for (const [pick, near] of nearest) {
      const value = MMR_LAMBDA * scoreOf(pick) - (1 - MMR_LAMBDA) * 100 * near;
      if (value > bestValue) {
        best = pick;
        bestValue = value;
      }
    }
    if (!best) break;
    chosen.push(best);
    nearest.delete(best);
    for (const [pick, near] of nearest) nearest.set(pick, Math.max(near, closeness(pick, best, typical)));
  }
  return [...chosen, ...pool.filter((pick) => !chosen.includes(pick)), ...ranked.slice(MMR_POOL)];
}

/** Whether readers of the reader's books are behind the pick, rather than only a list they share. */
export function hasReaderVotes({ parts, votes, tier }: Pick): boolean {
  return parts.similar > 0 && (!votes.length || !!tier || votes.some(({ storedList }) => !storedList));
}

function pickForYou(ranked: RankedPick[]): RankedPick[] {
  const selected: RankedPick[] = [];
  const authorCounts = new Map<string, number>();
  const seenSeries = new Set<string>();
  const seenSeriesAsins = new Set<string>();

  for (const pick of varyByFeel(ranked, MAX_PICKS_PER_SECTION * 2)) {
    if (pick.score < MIN_FOR_YOU_SCORE || (!hasReaderVotes(pick) && pick.parts.curated < MIN_CURATED_WITHOUT_VOTES)) continue;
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
/**
 * The one line that says how the pick relates to the reader's own books beyond "readers also bought": it feels like
 * one of them, a review compares them, or they share lists. The strongest vote decides, then the feel match.
 */
function relationSignal(pick: RankedPick, lists: ReadonlyMap<number, SeedList>): BuiltSignal | undefined {
  const vote = pick.strongest;
  const seedTitle = vote && shownTitle(lists.get(vote.seed.rank)?.match.title ?? vote.seed.title);
  if (vote?.kind === 'comparison' && seedTitle && !(vote.by === 'publisher' && vote.reversed)) {
    return { kind: 'comparison', seedTitle, by: vote.by ?? 'reader' };
  }
  if ((vote?.kind === 'lists' || vote?.kind === 'threads') && seedTitle && !vote.storedList) {
    return { kind: 'shared_lists', seedTitle, count: vote.count ?? 1, from: vote.kind };
  }
  const match = pick.feelMatch;
  if (!match?.anchor || !pick.feelProfile || match.part < FEEL_SIGNAL_MIN_PART) return undefined;
  const traits = sharedTraits(pick.feelProfile, match.anchor.profile);
  return traits.length ? { kind: 'feel', seedTitle: shownTitle(match.anchor.title), traits } : undefined;
}

function buildSignals(
  { title, parts, lane, voiceCount, weights, ratingAlone }: RankedPick,
  seedTitle: string | undefined,
  list: Extract<DiscoverSignal, { kind: 'list' }> | undefined,
  lanes: LaneFit,
  goodreads?: { title: string; otherSeedCount: number },
  relation?: BuiltSignal,
): BuiltSignal[] {
  const points = partPoints(parts, weights);
  const signals: { points: number; signal: BuiltSignal }[] = [];
  const namedByRelation = relation && relation.kind !== 'feel' && 'seedTitle' in relation && relation.seedTitle === seedTitle;
  if (parts.similar > 0 && seedTitle && seedTitle !== goodreads?.title && !namedByRelation)
    signals.push({ points: points.similar, signal: { kind: 'seeds', seedTitle, otherSeedCount: voiceCount - 1 } });
  if (goodreads) {
    const signal = { kind: 'seeds' as const, source: 'goodreads' as const, seedTitle: goodreads.title, otherSeedCount: goodreads.otherSeedCount };
    signals.push({ points: points.similar, signal });
  }
  if (list) signals.push({ points: points.curated, signal: list });
  if (title.rating !== null && title.ratingCount > 0 && (ratingAlone || parts.rating >= MIN_SIGNAL_PART)) {
    signals.push({ points: points.rating, signal: { kind: 'rating', source: 'audible', average: title.rating, count: title.ratingCount } });
  }
  if (lane && lane !== 'other' && lanes.weights.get(lane)! > 0 && parts.genre >= MIN_SIGNAL_PART) {
    signals.push({ points: points.genre, signal: { kind: 'genre', lane } });
  }
  const ranked = signals.sort((a, b) => b.points - a.points);
  const selected = ranked.slice(0, relation ? MAX_SIGNALS - 1 : MAX_SIGNALS);
  const readers = ranked.find(({ signal }) => 'source' in signal && signal.source === 'goodreads');
  if (readers && !selected.includes(readers)) selected.splice(-1, 1, readers);
  return [...(relation ? [relation] : []), ...selected.map(({ signal }) => signal)];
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
  return first && linkedListSignal(first.list, first.title, first.year, first.result, new Set(mentions.map(({ list }) => list)).size - 1);
}

export function buildItem(pick: RankedPick, source: SeedList | undefined, lanes: LaneFit, lists: ReadonlyMap<number, SeedList>): BuiltItem {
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
    ...(pick.tier?.reason ? { tierReason: pick.tier.reason, tierReasonSeeds: pick.tier.seeds } : {}),
    signals: buildSignals(
      pick,
      seedTitle,
      list,
      lanes,
      goodreads && {
        title: shownTitle(goodreads.match.title),
        otherSeedCount: new Set(readers.map(({ voice, seed }) => (voice ?? seed).rank)).size - 1,
      },
      relationSignal(pick, lists),
    ),
    voteSources: [
      ...(pick.votes.some(({ source, kind }) => source !== 'goodreads' && !kind) ? ['audible' as const] : []),
      ...(goodreads ? ['goodreads' as const] : []),
    ],
    ...(pick.mentions?.length ? { listSources: listSourcesOf(pick.mentions) } : {}),
    ...(goodreads ? { goodreadsSeed: seedWork(goodreads) } : {}),
    ...(pick.mentions?.some(({ list }) => list.startsWith('goodreads-')) ? { goodreads: true as const } : {}),
    ...(source ? { seed: seedWork(source) } : {}),
    ...(pick.parts.feel === undefined ? {} : { score: scoreBreakdown(pick.parts, pick.weights) }),
  };
}

function scoreBreakdown(parts: ScoreParts, weights: Required<ScoreWeights> = FEEL_SCORE_WEIGHTS): DiscoverScoreBreakdown {
  const points = partPoints(parts, weights);
  const part = (value: number | undefined, weight: number) => ({ points: Math.round((value ?? 0) * 10) / 10, max: Math.round(100 * weight) });
  return {
    readers: part(points.similar, weights.similar),
    taste: part(points.feel, weights.feel),
    reception: part(points.rating, weights.rating),
    critics: part(points.critics, weights.critics),
    awards: part(points.curated, weights.curated),
    lane: part(points.genre, weights.genre),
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
  byRank: ReadonlyMap<number, SeedList>,
  kind: 'next_after' | 'more_like',
): BuiltSection | undefined {
  for (const source of lists) {
    const { seed, match } = source;
    if (seed.lukewarm) continue;
    const matches = remaining.flatMap((pick) => {
      const vote = pick.bestVotes.get(seed.rank);
      return vote && vote.position < BECAUSE_POSITION_LIMIT ? [{ pick, vote }] : [];
    });
    const authorCounts = new Map<string, number>();
    const items = matches
      .sort((a, b) => voteValue(b.vote) - voteValue(a.vote))
      .filter(({ pick }) => withinAuthorCap(pick.title, authorCounts))
      .slice(0, MAX_PICKS_PER_SECTION)
      .map(({ pick }) => buildItem(pick, source, lanes, byRank));
    if (items.length < MIN_BECAUSE_PICKS) continue;

    const title = shownTitle(match.title);
    return {
      id: `${kind === 'next_after' ? 'because' : kind}:${workKey(seed)}`,
      kind: kind === 'next_after' ? 'because_you_read' : kind,
      title: `${kind === 'next_after' ? 'Next after' : 'More like'} ${title}`,
      ...(kind === 'more_like' ? { subtitle: 'Because you rated it 5 stars' } : {}),
      seed: { title },
      items,
    };
  }
  return undefined;
}

/** Not "For you": that names the Discover view the row sits in. */
export const FOR_YOU_TITLE = 'Picked for you';

const FICTION_LANES = [
  { lane: 'litrpg', title: 'LitRPG & progression' },
  { lane: 'science_fiction', title: 'Science fiction' },
  { lane: 'fantasy', title: 'Fantasy' },
] as const;

/** Starting books finished in the last month, newest first: those a "Next after" row may follow. */
export function recentlyFinished(lists: SeedList[], now: Date): SeedList[] {
  return lists
    .filter(({ seed }) => {
      const age = seed.finishedAt ? now.getTime() - seed.finishedAt.getTime() : Infinity;
      return age >= 0 && age <= BECAUSE_FINISHED_DAYS * DAY_MS;
    })
    .sort((a, b) => b.seed.finishedAt!.getTime() - a.seed.finishedAt!.getTime() || a.seed.rank - b.seed.rank);
}

export function isLighter(moods: DiscoverMood[]): boolean {
  return !moods.includes('dark') && (moods.includes('light') || moods.includes('funny'));
}

export function lighterRow(items: BuiltItem[]): BuiltSection | undefined {
  if (items.length < MIN_LIGHTER_PICKS) return undefined;
  return { id: 'lighter', kind: 'lighter', title: 'Something lighter', subtitle: 'Funny and lighthearted, between bigger books', items };
}

export function seriesRow(items: BuiltItem[]): BuiltSection | undefined {
  if (!items.length) return undefined;
  return { id: 'series', kind: 'series', title: 'Finish a series you started', subtitle: "The next book in a series you've read", items };
}

export function buildSections(
  picks: Pick[],
  lists: SeedList[],
  lanes: LaneFit,
  now = new Date(),
  nonfictionFinished = 0,
  moods: (work: WorkRef) => DiscoverMood[] = () => [],
  series: BuiltItem[] = [],
): BuiltSection[] {
  const voices = seedVoices(lists);
  const ranked = picks.map((pick) => rankPick(pick, voices)).sort(comparePicks);
  const byRank = new Map(lists.map((list) => [list.seed.rank, list]));
  const item = (pick: RankedPick) => buildItem(pick, pick.strongest && byRank.get(pick.strongest.seed.rank), lanes, byRank);

  const forYou = pickForYou(ranked);
  const shown = new Set(forYou);
  const remaining = ranked.filter((pick) => !shown.has(pick));
  const recent = recentlyFinished(lists, now);
  const next = becauseSection(remaining, recent, lanes, byRank, 'next_after');
  const earlier = new Set([...forYou.map(({ title }) => shownWorkKey(title)), ...(next?.items.map(({ workKey }) => workKey) ?? [])]);
  const fives = lists
    .filter(({ seed }) => seed.rating === 5 && next?.id !== `because:${workKey(seed)}`)
    .sort((a, b) => b.seed.weight - a.seed.weight || a.seed.rank - b.seed.rank);
  const more = becauseSection(
    remaining.filter(({ title }) => !earlier.has(shownWorkKey(title))),
    fives,
    lanes,
    byRank,
    'more_like',
  );
  for (const { workKey } of more?.items ?? []) earlier.add(workKey);
  const lighter = remaining.filter(({ title }) => !earlier.has(shownWorkKey(title)) && isLighter(moods(title))).slice(0, MAX_PICKS_PER_SECTION);
  const fiction = [...FICTION_LANES].sort((a, b) => lanes.part(b.lane) - lanes.part(a.lane));
  const laneRow = (lane: NonNullable<BuiltSection['lane']>, title: string): BuiltSection | undefined => {
    const sorted = remaining
      .filter(
        (pick) =>
          pick.lane === lane &&
          (pick.laneScore ?? pick.score) >= MIN_LANE_SCORE &&
          (pick.voiceCount !== 1 || pick.bestPosition < SINGLE_SEED_POSITION_LIMIT),
      )
      .sort((a, b) => (b.laneScore ?? b.score) - (a.laneScore ?? a.score) || comparePicks(a, b));
    const top = varyByFeel(sorted, MAX_LANE_PICKS, (pick) => pick.laneScore ?? pick.score).slice(0, MAX_LANE_PICKS);
    return top.length >= MIN_LANE_PICKS ? { id: `genre:${lane}`, kind: 'genre', lane, title, items: top.map(item) } : undefined;
  };
  const [first, ...rest] = fiction.flatMap(({ lane, title }) => laneRow(lane, title) ?? []);
  return [
    forYou.length ? { id: 'for_you', kind: 'for_you' as const, title: FOR_YOU_TITLE, items: forYou.map(item) } : undefined,
    next,
    more,
    lighterRow(lighter.map(item)),
    seriesRow(series),
    first,
    laneRow('nonfiction', nonfictionFinished >= NONFICTION_PERSONAL_MIN ? 'Nonfiction for you' : 'Nonfiction from the lists'),
    ...rest,
  ].filter((section): section is BuiltSection => section !== undefined);
}
