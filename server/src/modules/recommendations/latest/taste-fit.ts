import { MIN_FOR_YOU_SCORE } from '../discover.constants';
import { FEEL_SIGNAL_MIN_PART } from '../pipeline/feel';
import { hasReaderVotes, type Pick } from '../pipeline/pick-scoring';
import { shownWorkKey } from '../pipeline/work-identity';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';

/** Bounds the saved map: a build scores a few hundred to a few thousand books. */
export const MAX_TASTE_FIT = 3000;
/**
 * A list book counts as a match on a Latest card from this score. Most saved matches sit just above the For you
 * floor, which is enough to fill a row but too loose to tell a reader that a list's books fit their taste.
 */
export const LATEST_MATCH_SCORE = 45;

/**
 * The books a build found to match the reader, saved with it so the Latest feed can count matches on any list
 * without scoring again. Keys are `a:<ASIN>` and `w:<work key>`; `by` names the reader's book whose Audible
 * listeners most enjoyed a match, when there is one.
 */
export interface TasteFit {
  scores: Record<string, number>;
  by: Record<string, string>;
  /** Stored lists by id that hold books the reader liked (above zero) or disliked (below). */
  lists?: Record<string, number>;
}

/** The affinity of a short list with several liked books: the most a list's own books can move its card. */
const FULL_AFFINITY = 0.4;
const LIST_LIFT = 0.2;

/** A list with books the reader liked goes higher on the page, one with books they disliked lower. */
export function listLift(fit: TasteFit | undefined, listId: string): number {
  return LIST_LIFT * Math.max(-1, Math.min(1, (fit?.lists?.[listId] ?? 0) / FULL_AFFINITY));
}

/**
 * A match needs the score a For you pick needs, and readers of the reader's books, or a close feel, behind it. A pick made
 * by taste has already shown both.
 */
export function isTasteMatch(pick: Pick): boolean {
  return pick.score >= MIN_FOR_YOU_SCORE && (!!pick.weights || hasReaderVotes(pick) || (pick.parts.feel ?? 0) >= FEEL_SIGNAL_MIN_PART);
}

/** Only Audible "listeners also enjoyed" votes count, as that is what the card's seed signal says. */
function leadSeed(pick: Pick): string | undefined {
  const weights = new Map<string, number>();
  for (const { seed, voice, kind, source } of pick.votes) {
    if (kind || source === 'goodreads' || seed.weight <= 0) continue;
    const title = (voice ?? seed).title;
    weights.set(title, (weights.get(title) ?? 0) + seed.weight);
  }
  return [...weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
}

export function tasteFit(picks: Pick[], affinities: ReadonlyMap<string, number> = new Map()): TasteFit {
  const fit: TasteFit = { scores: {}, by: {} };
  const matches = picks.filter(isTasteMatch).sort((a, b) => b.score - a.score);
  for (const pick of matches.slice(0, MAX_TASTE_FIT)) {
    const score = Math.round(pick.score);
    const key = `w:${shownWorkKey(pick.title)}`;
    fit.scores[key] = Math.max(score, fit.scores[key] ?? 0);
    const asin = normalizeDiscoverAsin(pick.title.asin);
    if (asin) fit.scores[`a:${asin}`] = Math.max(score, fit.scores[`a:${asin}`] ?? 0);
    const seed = leadSeed(pick);
    if (seed && !fit.by[key]) fit.by[key] = seed;
  }
  const lists = [...affinities].filter(([, affinity]) => affinity !== 0);
  if (lists.length) fit.lists = Object.fromEntries(lists);
  return fit;
}

/** The book's match score, or undefined when it does not match. */
export function fitOf(fit: TasteFit | undefined, item: { workKey: string; audibleId: string | null }): { score: number; by?: string } | undefined {
  if (!fit) return undefined;
  const asin = normalizeDiscoverAsin(item.audibleId);
  const byWork = fit.scores[`w:${item.workKey}`];
  const score = Math.max(byWork ?? 0, asin ? (fit.scores[`a:${asin}`] ?? 0) : 0);
  if (score < LATEST_MATCH_SCORE) return undefined;
  const by = fit.by[`w:${item.workKey}`];
  return by ? { score, by } : { score };
}
