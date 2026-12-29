import type { DiscoverFeelTrait } from '@bookorbit/types';

export const FEEL_AXES = ['tone', 'humour', 'stakes', 'pace', 'density', 'emotion', 'wonder', 'romance', 'progression', 'drive', 'violence'] as const;
export type FeelAxis = (typeof FEEL_AXES)[number];

export const FEEL_VERSION = 1;
/** Where feel profiles, book records and Hardcover's rating are saved in the feel cache, by work key. */
export const FEEL_PROFILES = 'v1';
export const MIN_SHARED_AXES = 4;
/** A profile read from the blurb alone can't be surer than this, so one word in a description can't decide a match. */
export const BLURB_CONFIDENCE_CAP = 0.5;
export const VOTE_FEEL_FLOOR = 0.35;
export const NEGATIVE_FEEL_FACTOR = 0.5;
export const UNKNOWN_FEEL_PART = 0.5;
const THEME_TIE_BREAK = 0.05;
const THEME_MIN_SIMILARITY = 0.6;
export const TRAIT_HIGH = 0.7;
export const TRAIT_LOW = 0.3;
export const TRAIT_MIN_CONFIDENCE = 0.6;
export const FEEL_SIGNAL_MIN_PART = 0.6;

export interface FeelValue {
  /** 0 to 1, from one end of the axis to the other. */
  value: number;
  /** 0 to 1: how much the value is worth. */
  confidence: number;
}

export type FeelAxes = Partial<Record<FeelAxis, FeelValue>>;

export interface FeelComparison {
  title: string;
  author?: string;
  by: 'publisher' | 'critic' | 'reader';
  quote: string;
  /** Readers making the same comparison; a critic or the publisher counts once. */
  count: number;
}

export interface FeelProfile {
  version: number;
  axes: FeelAxes;
  themes: string[];
  comparisons?: FeelComparison[];
  /** Where each axis came from, for the replay report. */
  sources?: Partial<Record<FeelAxis, 'hardcover' | 'ai'>>;
  /** Built with the AI's read leading and Hardcover moods only confirming. Older profiles let Hardcover lead. */
  aiLeads?: true;
}

/** Hardcover's confidence once 15 readers gave the moods behind an axis (1 - e^-1): enough to confirm the AI. */
export const HARDCOVER_CONFIRM_CONFIDENCE = 1 - Math.exp(-1);
/** How far apart, on the 0 to 1 scale, the AI and Hardcover may sit and still agree. */
export const FEEL_AGREEMENT = 0.3;
/** Hardcover moods with no review read behind them, or overruled by it, count this much of their confidence. */
export const HARDCOVER_ALONE_FACTOR = 0.5;
export const FEEL_DISAGREEMENT_FACTOR = 0.75;

export interface FeelAnchor {
  profile: FeelProfile;
  /** Signed: negative for books the reader disliked. Already faded by age. */
  weight: number;
  title: string;
}

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** Null when the two books share fewer than MIN_SHARED_AXES axes: too little to call them alike or not. */
export function feelSimilarity(a: Pick<FeelProfile, 'axes'> | undefined, b: Pick<FeelProfile, 'axes'> | undefined): number | null {
  if (!a || !b) return null;
  let weighted = 0;
  let total = 0;
  let shared = 0;
  for (const axis of FEEL_AXES) {
    const left = a.axes[axis];
    const right = b.axes[axis];
    if (!left || !right) continue;
    const weight = Math.min(left.confidence, right.confidence);
    if (weight <= 0) continue;
    shared += 1;
    weighted += weight * Math.abs(left.value - right.value);
    total += weight;
  }
  if (shared < MIN_SHARED_AXES || total === 0) return null;
  // Squared so a pair that agrees on a few neutral axes but splits on tone and stakes still reads as unlike.
  return clamp(1 - weighted / total) ** 2;
}

/** Themes only break ties between books that already feel alike, so "reincarnation" alone never makes a match. */
export function themeBonus(a: FeelProfile | undefined, b: FeelProfile | undefined, similarity: number | null): number {
  if (!a || !b || similarity === null || similarity <= THEME_MIN_SIMILARITY) return 0;
  const themes = new Set(a.themes);
  return b.themes.some((theme) => themes.has(theme)) ? THEME_TIE_BREAK * similarity : 0;
}

/** How much of a "readers also bought" vote survives: all of it when the books feel alike, a third when they only share a premise. */
/**
 * How much a vote keeps once the pick's feel is checked against the seed that cast it. A vote as alike as `typical`
 * (the build's median) or more keeps all of it, so only unusually unlike books lose, and an unknown feel is neutral.
 */
export function voteFeelFactor(similarity: number | null, typical = 1): number {
  if (similarity === null || similarity >= typical) return 1;
  return VOTE_FEEL_FLOOR + (1 - VOTE_FEEL_FLOOR) * (similarity / typical);
}

/** The middle value, or undefined for none. */
export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export interface FeelMatch {
  part: number;
  /** False when the book or every anchor lacks a profile, so the part is a stand-in. */
  known: boolean;
  /** The anchor that gave the best positive match. */
  anchor?: FeelAnchor;
  similarity?: number;
}

/** Only a pick's nearest pool books count, so a long tail of mild likes can't flatten how it compares. */
export const FEEL_POOL_NEAREST = 20;

/**
 * How a pick feels beside the reader's whole pool: the weighted mean, over its nearest pool books, of how much more
 * alike than `typical` it is, signed by whether the reader liked each one. Closeness to a disliked book counts against
 * it. `typical` is the build's median likeness, so an ordinary pair adds nothing. The named anchor is the liked book
 * that adds the most.
 */
export function feelPart(candidate: FeelProfile | undefined, anchors: FeelAnchor[], typical = 0): FeelMatch {
  const near: { anchor: FeelAnchor; similarity: number }[] = [];
  for (const anchor of anchors) {
    const raw = feelSimilarity(candidate, anchor.profile);
    if (raw === null || anchor.weight === 0) continue;
    near.push({ anchor, similarity: clamp(raw + themeBonus(candidate, anchor.profile, raw)) });
  }
  if (!near.length) return { part: UNKNOWN_FEEL_PART, known: false };
  near.sort((a, b) => b.similarity - a.similarity);
  const span = typical < 1 ? 1 - typical : 1;
  let sum = 0;
  let total = 0;
  let best: { anchor: FeelAnchor; similarity: number; value: number } | undefined;
  for (const { anchor, similarity } of near.slice(0, FEEL_POOL_NEAREST)) {
    const centred = (similarity - typical) / span;
    const value = anchor.weight * centred * (anchor.weight < 0 ? NEGATIVE_FEEL_FACTOR : 1);
    sum += value;
    total += Math.abs(anchor.weight);
    if (anchor.weight > 0 && (!best || value > best.value)) best = { anchor, similarity, value };
  }
  return {
    part: clamp(0.5 + 0.5 * (sum / total)),
    known: true,
    ...(best && best.value > 0 ? { anchor: best.anchor, similarity: best.similarity } : {}),
  };
}

export const TRAIT_ENDS: [axis: FeelAxis, high: DiscoverFeelTrait | null, low: DiscoverFeelTrait | null][] = [
  ['tone', 'lighthearted', 'dark'],
  ['humour', 'funny', null],
  ['stakes', 'tense', 'cosy'],
  ['pace', 'fast_paced', 'slow_burn'],
  ['density', 'dense', 'easy_read'],
  ['emotion', 'emotional', null],
  ['wonder', 'wondrous', null],
  ['romance', 'romantic', null],
  ['progression', 'progression', null],
  ['drive', 'character_driven', 'plot_driven'],
  ['violence', null, 'gentle'],
];

/** Up to two traits on which both books are clearly at the same end, the most telling first. */
export function sharedTraits(a: FeelProfile, b: FeelProfile, limit = 2): DiscoverFeelTrait[] {
  const found: { trait: DiscoverFeelTrait; strength: number }[] = [];
  for (const [axis, high, low] of TRAIT_ENDS) {
    const left = a.axes[axis];
    const right = b.axes[axis];
    if (!left || !right || Math.min(left.confidence, right.confidence) < TRAIT_MIN_CONFIDENCE) continue;
    if (high && left.value > TRAIT_HIGH && right.value > TRAIT_HIGH) found.push({ trait: high, strength: Math.min(left.value, right.value) });
    if (low && left.value < TRAIT_LOW && right.value < TRAIT_LOW) found.push({ trait: low, strength: 1 - Math.max(left.value, right.value) });
  }
  return found
    .sort((x, y) => y.strength - x.strength || x.trait.localeCompare(y.trait))
    .slice(0, limit)
    .map(({ trait }) => trait);
}

/**
 * Joins two partial profiles axis by axis. `base` wins on every axis it holds with at least `keepAbove`
 * confidence; `fill` supplies the rest. Hardcover is the base, so AI only fills the gaps.
 */
/**
 * The AI's read of the reviews leads: readers' Hardcover moods are hit and miss. A mood enough readers gave confirms an
 * axis the AI agrees with, and costs it confidence when they disagree; with no read of the axis, Hardcover's moods
 * count at half their confidence.
 */
export function confirmFeel(ai: FeelProfile | undefined, hardcover: FeelProfile | undefined): FeelProfile | undefined {
  if (!ai && !hardcover) return undefined;
  const axes: FeelAxes = {};
  const sources: Partial<Record<FeelAxis, 'hardcover' | 'ai'>> = {};
  for (const axis of FEEL_AXES) {
    const read = ai?.axes[axis];
    const moods = hardcover?.axes[axis];
    if (read) {
      const trusted = moods && moods.confidence >= HARDCOVER_CONFIRM_CONFIDENCE;
      const agrees = trusted && Math.abs(moods.value - read.value) <= FEEL_AGREEMENT;
      const confidence = agrees
        ? Math.max(read.confidence, moods.confidence)
        : trusted
          ? read.confidence * FEEL_DISAGREEMENT_FACTOR
          : read.confidence;
      axes[axis] = { value: read.value, confidence };
      sources[axis] = 'ai';
    } else if (moods) {
      axes[axis] = { value: moods.value, confidence: moods.confidence * HARDCOVER_ALONE_FACTOR };
      sources[axis] = 'hardcover';
    }
  }
  return {
    version: Math.max(ai?.version ?? 0, hardcover?.version ?? 0),
    axes,
    themes: [...new Set([...(ai?.themes ?? []), ...(hardcover?.themes ?? [])])],
    comparisons: ai?.comparisons ?? hardcover?.comparisons,
    sources,
    aiLeads: true,
  };
}

/** A profile saved while Hardcover led, read under the new rule: its Hardcover axes count at half confidence. */
export function underAiLead(profile: FeelProfile): FeelProfile {
  if (profile.aiLeads) return profile;
  const axes: FeelAxes = { ...profile.axes };
  for (const axis of FEEL_AXES) {
    const value = axes[axis];
    if (value && profile.sources?.[axis] === 'hardcover') axes[axis] = { ...value, confidence: value.confidence * HARDCOVER_ALONE_FACTOR };
  }
  return { ...profile, axes };
}
