import { describe, expect, it } from 'vitest';

import audibleFixture from './__fixtures__/audible-reviews-project-hail-mary.json';
import { criticLean, readerSentiment, readersWithCounts, toneCounts, wholePercents } from './opinion-sentiment';

describe('opinion sentiment', () => {
  it('rounds shares to whole percents that add to 100, largest remainders first', () => {
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholePercents([2, 1, 0])).toEqual([67, 33, 0]);
    expect(wholePercents([995, 4, 1])).toEqual([100, 0, 0]);
    expect(wholePercents([985, 10, 5])).toEqual([99, 1, 0]);
    expect(wholePercents([0, 0, 0])).toBeNull();
    for (const counts of [
      [7, 13, 29],
      [1, 2, 3],
      [100, 0, 1],
    ]) {
      expect(wholePercents(counts)?.reduce((sum, value) => sum + value, 0)).toBe(100);
    }
  });

  it('reads the whole Audible rating spread: 4-5 stars positive, 3 mixed, 1-2 negative', () => {
    expect(readerSentiment(audibleFixture.rating.overall_distribution)).toEqual({
      positive: 98,
      mixed: 1,
      negative: 1,
      count: 318946,
      counts: { positive: 312894, mixed: 4193, negative: 1859 },
    });
    expect(readerSentiment({ num_five_star_ratings: 0, num_one_star_ratings: 0 })).toBeNull();
    expect(readerSentiment(null)).toBeNull();
    expect(readerSentiment({ num_five_star_ratings: 3, num_three_star_ratings: 'x', num_one_star_ratings: 1 })).toEqual({
      positive: 75,
      mixed: 0,
      negative: 25,
      count: 4,
      counts: { positive: 3, mixed: 0, negative: 1 },
    });
  });

  it('gives a spread saved before raw counts its counts from the shares, adding to the total', () => {
    expect(readersWithCounts({ positive: 86, mixed: 9, negative: 5, count: 5800 })?.counts).toEqual({ positive: 4988, mixed: 522, negative: 290 });
    const derived = readersWithCounts({ positive: 64, mixed: 23, negative: 13, count: 37 })!.counts!;
    expect(derived.positive + derived.mixed + derived.negative).toBe(37);
    expect(derived).toEqual({ positive: 24, mixed: 8, negative: 5 });
    const saved = { positive: 98, mixed: 1, negative: 1, count: 10, counts: { positive: 8, mixed: 1, negative: 1 } };
    expect(readersWithCounts(saved)).toBe(saved);
    expect(readersWithCounts(null)).toBeNull();
    expect(readersWithCounts(undefined)).toBeNull();
  });

  it('leans to the most common tone, and to mixed on a tie or split critics without a majority', () => {
    const lean = (...tones: ('positive' | 'mixed' | 'negative')[]) => criticLean(toneCounts(tones));
    expect(lean()).toBeNull();
    expect(lean('positive')).toBe('positive');
    expect(lean('negative', 'negative', 'mixed')).toBe('negative');
    expect(lean('positive', 'positive', 'negative')).toBe('positive');
    expect(lean('positive', 'negative')).toBe('mixed');
    expect(lean('positive', 'mixed')).toBe('mixed');
    expect(lean('positive', 'positive', 'mixed', 'negative')).toBe('mixed');
    expect(lean('mixed', 'mixed', 'positive', 'negative')).toBe('mixed');
    expect(lean('positive', 'positive', 'positive', 'mixed', 'negative')).toBe('positive');
  });
});
