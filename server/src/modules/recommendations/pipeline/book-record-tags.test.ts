import { describe, expect, it } from 'vitest';

import { withoutOpposites } from './book-record-tags';

const PAIRS = [
  ['diverse characters', 'not diverse characters'],
  ['loveable characters', 'unloveable characters'],
  ['strong character development', 'weak character development'],
  ['character driven', 'plot driven'],
];

describe('withoutOpposites', () => {
  it('drops both sides of a contradiction when nobody counted them', () => {
    for (const pair of PAIRS) expect(withoutOpposites(['fantasy', ...pair, 'dark'])).toEqual(['fantasy', 'dark']);
  });

  it('keeps one side when the other is not there', () => {
    for (const [left, right] of PAIRS) {
      expect(withoutOpposites([left])).toEqual([left]);
      expect(withoutOpposites([right])).toEqual([right]);
    }
  });

  it('keeps a leader with three times the readers and at least five of them', () => {
    const kept = (left: number, right: number) =>
      withoutOpposites(
        ['character driven', 'plot driven'],
        new Map([
          ['character driven', left],
          ['plot driven', right],
        ]),
      );
    expect(kept(6, 2)).toEqual(['character driven']);
    expect(kept(2, 6)).toEqual(['plot driven']);
    expect(kept(5, 1)).toEqual(['character driven']);
    expect(kept(5, 2)).toEqual([]);
    expect(kept(4, 1)).toEqual([]);
    expect(kept(9, 9)).toEqual([]);
  });

  it('always drops the tag that says nothing', () => {
    expect(withoutOpposites(['a mix driven', 'cozy'])).toEqual(['cozy']);
    expect(withoutOpposites(['a mix driven'], new Map([['a mix driven', 90]]))).toEqual([]);
  });
});
