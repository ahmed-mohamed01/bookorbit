import {
  AUDIBLE_RATING_FLOOR,
  AUDIBLE_RATING_PRIOR,
  AUDIBLE_RATING_SPAN,
  CURATED_SATURATION,
  DISLIKED_VOTE_FACTOR,
  FEEL_SCORE_WEIGHTS,
  MISSING_RATING_PART,
  SCORE_WEIGHTS,
  SIMILAR_SATURATION,
  VOTE_WEIGHT_DECAY,
} from '../discover.constants';

/** Each part runs from 0 to 1. */
export interface ScoreParts {
  similar: number;
  genre: number;
  rating: number;
  curated: number;
  /** Present only while ranking by feel is on. */
  feel?: number;
  /** The critics' lean. Present only while ranking by feel is on. */
  critics?: number;
}

export interface CuratedMention {
  list: string;
  weight: number;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

export function voteWeight(seedWeight: number, position: number): number {
  return seedWeight / (1 + VOTE_WEIGHT_DECAY * position);
}

/** Takes one vote per series or single book the reader knows, and the disliked ones with their negative weight. */
export function similarPart(liked: number[], disliked: number[] = []): number {
  const votes = sum(liked) - DISLIKED_VOTE_FACTOR * sum(disliked.map(Math.abs));
  return 1 - Math.exp(-Math.max(votes, 0) / SIMILAR_SATURATION);
}

export function ratingPart(average: number | null, count: number): number {
  if (average === null || count <= 0) return MISSING_RATING_PART;
  const prior = AUDIBLE_RATING_PRIOR;
  const settled = (count * average + prior.count * prior.average) / (count + prior.count);
  return Math.min(1, Math.max(0, (settled - AUDIBLE_RATING_FLOOR) / AUDIBLE_RATING_SPAN));
}

export function curatedPart(mentions: CuratedMention[]): number {
  const byList = new Map<string, number>();
  for (const { list, weight } of mentions) byList.set(list, Math.max(weight, byList.get(list) ?? 0));
  return 1 - Math.exp(-sum([...byList.values()]) / CURATED_SATURATION);
}

/** What each part adds to the score before penalties, out of 100. */
export function partPoints(parts: ScoreParts, weights: ScoreWeights = parts.feel === undefined ? SCORE_WEIGHTS : FEEL_SCORE_WEIGHTS): ScoreParts {
  return {
    similar: 100 * weights.similar * parts.similar,
    genre: 100 * weights.genre * parts.genre,
    rating: 100 * weights.rating * parts.rating,
    curated: 100 * weights.curated * parts.curated,
    ...(parts.feel === undefined ? {} : { feel: 100 * (weights.feel ?? 0) * parts.feel }),
    ...(parts.critics === undefined ? {} : { critics: 100 * (weights.critics ?? 0) * parts.critics }),
  };
}

export interface ScoreWeights {
  similar: number;
  genre: number;
  rating: number;
  curated: number;
  feel?: number;
  critics?: number;
}

export function totalScore(parts: ScoreParts, { author = 1, weights }: { author?: number; weights?: ScoreWeights } = {}): number {
  const { similar, genre, rating, curated, feel = 0, critics = 0 } = partPoints(parts, weights);
  return (similar + genre + rating + curated + feel + critics) * author;
}
