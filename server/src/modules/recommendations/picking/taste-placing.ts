import type { DiscoverTitle } from '../providers/audible-similar.client';
import { primarySeries } from '../pipeline/pick-filter';
import { similarOf, type Pick, type SeedWork, type Vote } from '../pipeline/pick-scoring';
import { criticPart } from '../pipeline/reception';
import { ratingPart, totalScore } from '../pipeline/score';
import type { Seed } from '../pipeline/seed-selection';
import { sameWork } from '../pipeline/work-identity';
import { sameSeries } from '../tastes/taste-books';
import {
  LOVED_RATING,
  LOVED_RATING_COUNT,
  MIN_SOURCES,
  POOR_RATING_COUNT,
  PRAISE_SATURATION,
  SOURCE_SHARE,
  TASTE_SCORE_WEIGHTS,
} from './picking-constants';
import { fitPart, type Judgement, type TasteJudge } from './taste-judge';
import type { TasteMembers } from './taste-members';
import type { RatingBar } from './taste-rating-bar';

/** A scored pick with what its record says of it. */
export interface JudgedPick {
  pick: Pick;
  judgement: Judgement;
  /** The award bodies and list sources that name it, as the card shows them. */
  sources: string[];
  communitySources?: number;
  /** A saved award went to it. */
  won: boolean;
  bonus?: number;
}

/** What the author does to a score. `dismissed` holds the authors whose dismissed books count here: all of them when left out. */
export type AuthorPenalty = (title: DiscoverTitle, dismissed?: ReadonlySet<string>) => number;

/** A pick in the taste it suits best. */
export interface PlacedPick extends JudgedPick {
  taste: number;
}

/** Readers' own words or habits. A saved list that holds both books, or what a publisher says, is not one. */
export function isReaderLink({ storedList, by }: Vote): boolean {
  return !storedList && by !== 'publisher';
}

export function hasWon({ awards }: Pick): boolean {
  return awards.some(({ result }) => result === 'winner');
}

/** Enough listeners rate it highly to speak for it, though nothing the reader liked leads to it. */
export function isLoved({ title }: globalThis.Pick<Pick, 'title'>, bar?: RatingBar): boolean {
  const stars = title.rating ?? 0;
  return (stars >= LOVED_RATING && title.ratingCount >= LOVED_RATING_COUNT) || (!!bar && stars >= bar.rating && title.ratingCount >= bar.ratingCount);
}

/** The links that may speak for a pick: a series says nothing of itself. */
function linksOf({ title, votes }: Pick): Vote[] {
  const own = { seriesName: primarySeries(title)?.name ?? null, authors: title.authors };
  return votes.filter((vote) => isReaderLink(vote) && !sameSeries(vote.seed, own) && !sameWork(vote.seed, title));
}

/** Unknown is not poor: most good books never get a newspaper review. */
export function isPoorlyReceived({ title, parts }: Pick): boolean {
  const disliked = title.ratingCount >= POOR_RATING_COUNT && ratingPart(title.rating, title.ratingCount) === 0;
  return disliked || (parts.critics !== undefined && parts.critics < criticPart(null));
}

/** What awards and lists say of a book, from 0 to 1. */
export function praiseCount({ sources, communitySources = 0 }: globalThis.Pick<JudgedPick, 'sources' | 'communitySources'>): number {
  return sources.length + communitySources;
}

export function praisePart(judged: globalThis.Pick<JudgedPick, 'won' | 'sources' | 'communitySources'>): number {
  return 1 - Math.exp(-(Number(judged.won) + SOURCE_SHARE * praiseCount(judged)) / PRAISE_SATURATION);
}

/** The pick scored by its fit, each link counted by the share its book has here. One without a share is left out. */
export function scoredBy(
  pick: Pick,
  fit: number,
  disliked: number,
  shareOf: (work: Seed | SeedWork) => number,
  authorPenalty: (title: DiscoverTitle) => number,
  curated: number,
): Pick {
  // The fit has judged how alike they are, so a link is not discounted for that again.
  const votes = linksOf(pick).flatMap((vote) => {
    const share = shareOf(vote.seed);
    return share > 0 ? [{ ...vote, feel: share }] : [];
  });
  const tier = pick.tier?.seeds?.some((seed) => shareOf(seed) === 1) ? pick.tier : undefined;
  const linked = { ...pick, votes, tier, feelMatch: undefined, laneScore: undefined };
  const { rating, ratingCount } = pick.title;
  const parts = { ...pick.parts, similar: similarOf(linked), feel: fitPart(fit, disliked), rating: ratingPart(rating, ratingCount), curated };
  const weights = TASTE_SCORE_WEIGHTS;
  return { ...linked, parts, weights, score: totalScore(parts, { author: authorPenalty(pick.title), weights }) };
}

export function withReviewScore(pick: Pick, bonus?: number): Pick {
  return bonus ? { ...pick, score: pick.score + bonus } : pick;
}

/** The pick in its best shown taste: one it fits and has something to speak for it in. Null when there is none. */
export function placed(
  judged: JudgedPick,
  judge: TasteJudge,
  members: TasteMembers,
  authorPenalty: AuthorPenalty,
  ratingBars?: readonly (RatingBar | undefined)[],
): PlacedPick | null {
  const { pick, judgement, won } = judged;
  if (isPoorlyReceived(pick)) return null;
  const curated = praisePart(judged);
  const backed = won || praiseCount(judged) >= MIN_SOURCES;
  let best: PlacedPick | null = null;
  for (const [index, { taste }] of judge.tastes.entries()) {
    if (taste.hidden || !judge.passes(judgement, index)) continue;
    let scored = scoredBy(
      pick,
      judgement.fits[index]! + judgement.pulls[index],
      judge.dislikedIn(judgement, [index]),
      (work) => members.shareIn(work, index),
      (title) => authorPenalty(title, judge.dismissedAuthors([index])),
      curated,
    );
    if (!backed && !scored.votes.length && !scored.tier) {
      if (!isLoved(pick, ratingBars?.[index])) continue;
      scored = { ...scored, ratingAlone: true };
    }
    if (!best || scored.score > best.pick.score) best = { ...judged, pick: scored, taste: index };
  }
  return best;
}
