import { createHash } from 'node:crypto';

import type { BookRecord } from '../pipeline/book-record';
import type { FeelProfile } from '../pipeline/feel';
import { knownAnswers } from '../pipeline/reader-answers';
import type { BookVectors } from './book-vectors.service';
import { dot, meanOf, VECTOR_SIZE } from './vector-math';

export const SAMPLE_BOOKS = 400;
export const SAMPLE_MIN_BOOKS = 50;
export const SAMPLE_MIN_APPEAL = 3;
/** An answer known in fewer books of the sample has no usual value, and is left out of the match. */
export const SAMPLE_MIN_ANSWERED = 20;
/** Two phrases this close say the same thing. */
export const SAME_PHRASE = 0.72;

export type PhraseSide = 'appeal' | 'putOffs';

export interface SampleBook extends BookVectors {
  key: string;
  record: BookRecord;
  profile: FeelProfile | null;
}

/** The mean vectors and answers of the sample: what an ordinary book looks like. */
export interface UsualBook {
  appeal: Float32Array;
  putOffs: Float32Array;
  about: Float32Array;
  /** In the order of `knownAnswers`. */
  answers: (number | null)[];
}

/** What `describe` needs of commonness for one book. */
export interface BookCommonness {
  /** False when too few books are known: every weight is 1 and the usual book is zero. */
  ready: boolean;
  usual: UsualBook;
  /** 0 for a phrase every book gets, 1 for one no other book does, in the order of the record. */
  appeal: number[];
  putOffs: number[];
}

/** The order books are sampled in: by hash, so the same books are chosen while they are there. */
export function sampleOrder(keys: readonly string[]): string[] {
  return keys
    .map((key) => ({ key, hash: createHash('sha256').update(key).digest('hex') }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .map(({ key }) => key);
}

export function usualBook(books: readonly SampleBook[]): UsualBook {
  const size = books[0]?.about.length ?? VECTOR_SIZE;
  return {
    appeal: meanOf(
      books.flatMap(({ appeal }) => appeal),
      size,
    ),
    putOffs: meanOf(
      books.flatMap(({ putOffs }) => putOffs),
      size,
    ),
    about: meanOf(
      books.map(({ about }) => about),
      size,
    ),
    answers: usualAnswers(books),
  };
}

export function usualAnswers(books: readonly Pick<SampleBook, 'record'>[]): (number | null)[] {
  const known = books.map(({ record }) => knownAnswers(record.answers));
  return knownAnswers(undefined).map((_, i) => {
    const values = known.flatMap((answers) => answers[i]?.value ?? []);
    return values.length < SAMPLE_MIN_ANSWERED ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
  });
}

export function noUsualBook(): UsualBook {
  return usualBook([]);
}

/** How many sample books have a phrase on this side that says the same. */
export function booksSaying(phrase: Float32Array, side: PhraseSide, sample: readonly SampleBook[]): number {
  let count = 0;
  for (const book of sample) {
    for (const other of book[side]) {
      if (dot(phrase, other) < SAME_PHRASE) continue;
      count++;
      break;
    }
  }
  return count;
}

/** `books` counts the phrase's own book too, so a phrase no other book gets weighs 1. */
export function rarityWeight(books: number, sampleSize: number): number {
  if (sampleSize < 2) return 1;
  return Math.min(1, Math.max(0, Math.log(sampleSize / Math.max(1, books)) / Math.log(sampleSize)));
}
