import { describe, expect, it } from 'vitest';

import { curatedPart, ratingPart, similarPart, totalScore, voteWeight } from './score';

describe('score', () => {
  it('weakens a vote by place, starting from the first', () => {
    expect(voteWeight(1.5, 0)).toBe(1.5);
    expect(voteWeight(1, 10)).toBe(0.5);
  });

  it('saturates the similar votes, takes half of each disliked one, and stops at 0', () => {
    expect(similarPart([1.2])).toBeCloseTo(1 - Math.exp(-1));
    expect(similarPart([1], [-1])).toBeCloseTo(1 - Math.exp(-0.5 / 1.2));
    expect(similarPart([0.2], [-1])).toBe(0);
    expect(similarPart([])).toBe(0);
  });

  it('pulls a rating with few votes to the average and keeps it in range', () => {
    expect(ratingPart(5, 500)).toBeCloseTo((4.65 - 4) / 0.8);
    expect(ratingPart(5, 1)).toBeCloseTo(0.3767, 3);
    expect(ratingPart(5, 10_000_000)).toBe(1);
    expect(ratingPart(2, 10_000_000)).toBe(0);
    expect(ratingPart(null, 900)).toBe(0.4);
    expect(ratingPart(4.9, 0)).toBe(0.4);
  });

  it('counts each list once, at its best', () => {
    const hugo = { list: 'hugo', weight: 1 };
    expect(curatedPart([{ ...hugo, weight: 0.6 }, hugo, { ...hugo, weight: 0.6 }])).toBeCloseTo(1 - Math.exp(-1 / 1.5));
    expect(curatedPart([hugo, { list: 'nebula', weight: 0.6 }])).toBeCloseTo(1 - Math.exp(-1.6 / 1.5));
    expect(curatedPart([])).toBe(0);
  });

  it('runs from 0 to 100 and multiplies the penalties', () => {
    const full = { similar: 1, genre: 1, rating: 1, curated: 1 };
    expect(totalScore(full)).toBeCloseTo(100);
    expect(totalScore({ similar: 1, genre: 0, rating: 0, curated: 0 })).toBeCloseTo(45);
    expect(totalScore(full, { exposure: 0.9, author: 0.5 })).toBeCloseTo(45);
  });
});
