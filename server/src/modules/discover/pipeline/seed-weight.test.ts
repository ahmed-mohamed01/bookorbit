import type { ReadStatus } from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

import { opinionWeight, recency, unitWeight } from './seed-weight';

const NOW = new Date('2026-12-13T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

describe('opinionWeight', () => {
  it.each<[string, ReadStatus[], number | null, number, number | null]>([
    ['rated 5', ['read'], 5, 1, 1],
    ['rated 4', ['read'], 4, 1, 0.8],
    ['rated 4.5, between a four and a five', ['read'], 4.5, 1, 0.9],
    ['rated 3.5, between a three and a four', ['read'], 3.5, 1, 0.55],
    ['rated 3.5 without finishing, as a four alone says', ['want_to_read'], 3.5, 0, 0.8],
    ['rated 1.5, between a one and a two', ['read'], 1.5, 1, -0.75],
    ['rated 0.5, as a one says, not lifted by a plain finish', ['read'], 0.5, 1, -1],
    ['rated 4 and reading again', ['rereading'], 4, 1, 0.9],
    ['rated 4 without finishing', ['want_to_read'], 4, 0, 0.8],
    ['reading with a five', ['reading'], 5, 0, null],
    ['on hold with a two', ['on_hold'], 2, 0, null],
    ['reading again', ['rereading'], null, 1, 0.9],
    ['finished with two more of the series', ['read'], null, 3, 0.8],
    ['finished with one more of the series', ['read'], null, 2, 0.6],
    ['finished in one format and open in another', ['reading', 'read'], null, 1, 0.6],
    ['rated 3, whatever the series', ['read'], 3, 9, 0.3],
    ['rated 3 without finishing', ['reading'], 3, 0, null],
    ['rated 2', ['read'], 2, 1, -0.5],
    ['given up', ['abandoned'], null, 0, -0.7],
    ['given up though rated 5', ['abandoned'], 5, 0, -0.7],
    ['rated 1 and given up', ['abandoned'], 1, 0, -1],
    ['open', ['reading'], null, 5, null],
    ['on hold', ['on_hold'], null, 5, null],
    ['skimmed', ['skimmed'], null, 5, null],
  ])('weighs a book %s', (_name, statuses, rating, seriesFinished, weight) => {
    expect(opinionWeight({ statuses: new Set(statuses), rating, seriesFinished })).toBe(weight);
  });
});

describe('unitWeight', () => {
  it('caps The Wheel of Time with fourteen fives at 1.5 and leaves a single five at 1', () => {
    expect(unitWeight(Array<number>(14).fill(1), 14)).toBe(1.5);
    expect(unitWeight([1], 1)).toBe(1);
    expect(unitWeight([0.8], 0)).toBe(0.8);
    expect(unitWeight([0.6, 0.8], 2)).toBeCloseTo(0.8 * (1 + 0.25 * Math.log(2)));
  });

  it('is negative only when nothing in the series was liked', () => {
    expect(unitWeight([-1, 0.6], 2)).toBeGreaterThan(0);
    expect(unitWeight([-0.5, -1], 1)).toBe(-1);
    expect(unitWeight([-1], 1000)).toBe(-1.5);
  });
});

describe('recency', () => {
  it('halves in a year and stops at a quarter', () => {
    expect(recency(NOW, NOW)).toBe(1);
    expect(recency(daysAgo(365), NOW)).toBeCloseTo(0.5);
    expect(recency(daysAgo(3000), NOW)).toBe(0.25);
    expect(recency(null, NOW)).toBe(0.25);
    expect(recency(daysAgo(-5), NOW)).toBe(1);
    expect(recency(daysAgo(120), NOW, 120, 0.05)).toBeCloseTo(0.5);
    expect(recency(null, NOW, 120, 0.05)).toBe(0.05);
  });
});
