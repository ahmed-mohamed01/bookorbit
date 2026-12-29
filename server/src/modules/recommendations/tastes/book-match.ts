import type { BookRecord, RecordKind, RecordKnown, RecordSpread } from '../pipeline/book-record';
import { feelSimilarity, type FeelAxes, type FeelProfile } from '../pipeline/feel';
import { knownAnswers, type ReaderAnswers } from '../pipeline/reader-answers';
import type { BookVectors } from './book-vectors.service';
import type { BookCommonness, UsualBook } from './phrase-commonness';
import { apartFrom, dot, unit } from './vector-math';

export const SPREAD_WEIGHT: Record<RecordSpread, number> = { many: 1, some: 0.8, few: 0.5 };
export const LIKENESS_WEIGHT = { readers: 0.45, feel: 0.25, about: 0.3, moods: 0.2 } as const;
const NONFICTION_WEIGHT = { readers: 0.35, feel: 0.15, about: 0.5, moods: 0 } as const;
const SCALE_PAIRS = 3_000;
const SCALE_SEED = 20_261_228;
const PARTS = ['readers', 'feel', 'about', 'moods'] as const;
const MIN_SHARED_ANSWERS = 4;
/** Taken from both confidences, so a barely known answer hardly counts. */
const CONFIDENCE_FLOOR = 0.4;
/** With fewer pairs that both have answers, how alike they usually are is not known yet. */
const MIN_MOOD_PAIRS = 100;

type LikenessPart = (typeof PARTS)[number];

/** One answer, less what it usually is. */
interface OwnAnswer {
  value: number;
  weight: number;
}

/** One book as the match sees it. */
export interface BookPoint {
  /** What its readers liked, set apart from what is said of every book. Null when no reader has said. */
  readers: Float32Array | null;
  about: Float32Array | null;
  axes: FeelAxes;
  themes: string[];
  known: RecordKnown;
  kind?: RecordKind;
  /** The reader's answers, set apart from the usual book's, in the order of `knownAnswers`. Null where not known. */
  answers?: readonly (OwnAnswer | null)[];
}

/** Each part as measured; `total` is in standard scores, so 0 is an ordinary pair. */
export interface Likeness extends Record<LikenessPart, number | null> {
  /** Null when either book's readers are not known: that is too little to match on. */
  total: number | null;
  /** The total without the feel and the moods, so a gentler or darker book on the same ground still scores high. */
  moodless: number | null;
  /** `about` in standard scores. */
  subject: number | null;
}

interface PartScale {
  mean: number;
  deviation: number;
}

/** `moods` is absent while too few books have answers, and is then left out of every total. */
export type LikenessScale = Record<Exclude<LikenessPart, 'moods'>, PartScale> & { moods?: PartScale };

/** `phraseWeights` are the reader's own, from `appealWeights`, in the order of `record.appeal`. */
export function describe(
  record: BookRecord,
  profile: FeelProfile | null | undefined,
  vectors: BookVectors,
  commonness: BookCommonness,
  phraseWeights?: readonly number[],
): BookPoint {
  const sum = new Float32Array(vectors.about.length);
  for (const [i, { spread }] of record.appeal.entries()) {
    const own = apartFrom(vectors.appeal[i], commonness.usual.appeal);
    const weight = SPREAD_WEIGHT[spread] * commonness.appeal[i] * (phraseWeights?.[i] ?? 1);
    if (own) for (let n = 0; n < sum.length; n++) sum[n] += own[n] * weight;
  }
  return {
    readers: unit(sum),
    about: apartFrom(vectors.about, commonness.usual.about),
    ...saidOf(record, profile, commonness.usual),
  };
}

/** The part of a point that needs no vectors. */
export function saidOf(
  record: BookRecord,
  profile: FeelProfile | null | undefined,
  usual: Pick<UsualBook, 'answers'>,
): Omit<BookPoint, 'readers' | 'about'> {
  return {
    axes: profile?.axes ?? {},
    themes: profile?.themes ?? [],
    known: record.known,
    kind: record.kind,
    ...(record.answers && { answers: ownAnswers(record.answers, usual) }),
  };
}

function ownAnswers(answers: ReaderAnswers, usual: Pick<UsualBook, 'answers'>): (OwnAnswer | null)[] {
  return knownAnswers(answers).map((answer, i) => {
    const mean = usual.answers[i] ?? null;
    return answer && mean !== null ? { value: answer.value - mean, weight: answer.confidence - CONFIDENCE_FLOOR } : null;
  });
}

/** Fiction and nonfiction never share a taste, however alike their readers' praise reads. */
export function differentKinds(a: Pick<BookPoint, 'kind'>, b: Pick<BookPoint, 'kind'>): boolean {
  return a.kind !== undefined && b.kind !== undefined && a.kind !== b.kind;
}

export function likeness(a: BookPoint, b: BookPoint, scale: LikenessScale): Likeness {
  const parts = partsOf(a, b);
  const standard = (part: LikenessPart) => {
    const value = parts[part];
    const usual = scale[part];
    if (value === null || !usual) return null;
    const { mean, deviation } = usual;
    return deviation > 0 ? (value - mean) / deviation : 0;
  };
  const scores = { readers: standard('readers'), feel: standard('feel'), about: standard('about'), moods: standard('moods') };
  const known = parts.readers !== null;
  const weights = a.kind === 'nonfiction' && b.kind === 'nonfiction' ? NONFICTION_WEIGHT : LIKENESS_WEIGHT;
  return {
    ...parts,
    total: known ? weighed(scores, PARTS, weights) : null,
    moodless: known ? weighed(scores, ['readers', 'about'], weights) : null,
    subject: scores.about,
  };
}

/** The mean by weight over the parts that are known. */
function weighed(scores: Record<LikenessPart, number | null>, parts: readonly LikenessPart[], by: Readonly<Record<LikenessPart, number>>): number {
  let sum = 0;
  let weights = 0;
  for (const part of parts) {
    const score = scores[part];
    if (score === null) continue;
    sum += by[part] * score;
    weights += by[part];
  }
  return sum / weights;
}

/** How alike two books of this list usually are, part by part, from the same random pairs every time. */
export function likenessScale(points: readonly BookPoint[]): LikenessScale {
  const known = points.filter(({ readers }) => readers !== null);
  const values: Record<LikenessPart, number[]> = { readers: [], feel: [], about: [], moods: [] };
  const random = seededRandom(SCALE_SEED);
  for (let pair = 0; pair < SCALE_PAIRS && known.length > 1; pair++) {
    const first = Math.floor(random() * known.length);
    const second = (first + 1 + Math.floor(random() * (known.length - 1))) % known.length;
    const parts = partsOf(known[first], known[second]);
    for (const part of PARTS) if (parts[part] !== null) values[part].push(parts[part]);
  }
  return {
    readers: spreadOf(values.readers),
    feel: spreadOf(values.feel),
    about: spreadOf(values.about),
    ...(values.moods.length >= MIN_MOOD_PAIRS && { moods: spreadOf(values.moods) }),
  };
}

function partsOf(a: BookPoint, b: BookPoint): Record<LikenessPart, number | null> {
  const squared = feelSimilarity(a, b);
  return {
    readers: a.readers && b.readers ? dot(a.readers, b.readers) : null,
    // Squaring suits a pick against one seed; a standard score needs the plain mean gap.
    feel: squared === null ? null : Math.sqrt(squared),
    about: a.about && b.about ? dot(a.about, b.about) : null,
    moods: moodLikeness(a.answers, b.answers),
  };
}

/** The cosine over the answers known in both books: alike when both lean the same way from the usual book. */
function moodLikeness(a: BookPoint['answers'], b: BookPoint['answers']): number | null {
  if (!a || !b) return null;
  let shared = 0;
  let product = 0;
  let first = 0;
  let second = 0;
  for (const [i, left] of a.entries()) {
    const right = b[i];
    if (!left || !right) continue;
    const weight = left.weight * right.weight;
    shared++;
    product += weight * left.value * right.value;
    first += weight * left.value ** 2;
    second += weight * right.value ** 2;
  }
  return shared >= MIN_SHARED_ANSWERS && first > 0 && second > 0 ? product / Math.sqrt(first * second) : null;
}

function spreadOf(values: number[]): { mean: number; deviation: number } {
  if (!values.length) return { mean: 0, deviation: 0 };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { mean, deviation: Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) };
}

/** Mulberry32: small, and the same numbers for the same seed. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}
