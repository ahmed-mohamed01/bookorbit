import { describe, expect, it } from 'vitest';

import { appealWeights } from './appeal-weights';
import type { BookRecord } from './book-record';

const baseRecord: BookRecord = {
  version: 2,
  kind: 'fiction',
  about: 'A mystery with a lively cast.',
  subgenres: [],
  appeal: [],
  putOffs: [],
  tags: [],
  known: 'well',
  reviewsRead: 6,
};

const record: BookRecord = {
  ...baseRecord,
  appeal: [
    { text: 'vivid cast', spread: 'many', letter: 'c' },
    { text: 'tight plot', spread: 'some', letter: 'p' },
    { text: 'fun', spread: 'some', letter: null },
  ],
};
const scores = { c: 10, a: 5, w: 5, p: 1, i: 5, l: 5 };

describe('appealWeights', () => {
  it('lifts what the reader scored high and lowers what they scored low', () => {
    expect(appealWeights(record, { cawpile: scores, cawpileVariant: 'fiction' })).toEqual([1.5, 0.5, 1]);
  });

  it('uses a neutral weight when a score is missing', () => {
    const cawpile = { ...scores };
    Reflect.deleteProperty(cawpile, 'c');
    expect(appealWeights(record, { cawpile, cawpileVariant: 'fiction' })).toEqual([1, 0.5, 1]);
  });

  it('uses a neutral weight when a score is NaN', () => {
    expect(appealWeights(record, { cawpile: { ...scores, c: NaN }, cawpileVariant: 'fiction' })).toEqual([1, 0.5, 1]);
  });

  it('weighs nothing without scores or with the other kind of score sheet', () => {
    expect(appealWeights(record, { cawpile: null, cawpileVariant: null })).toEqual([1, 1, 1]);
    expect(appealWeights(record, { cawpile: scores, cawpileVariant: 'nonfiction' })).toEqual([1, 1, 1]);
  });
});
