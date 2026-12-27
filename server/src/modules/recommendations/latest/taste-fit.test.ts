import { describe, expect, it } from 'vitest';

import type { Pick } from '../pipeline/pick-scoring';
import { shownWorkKey } from '../pipeline/work-identity';
import { fitOf, isTasteMatch, listLift, tasteFit } from './taste-fit';

function pick(
  title: string,
  score: number,
  parts: Partial<Pick['parts']>,
  seeds: { title: string; weight: number; goodreads?: boolean }[] = [],
): Pick {
  return {
    title: { title, authors: ['Author'], asin: `B0${title.length.toString().padStart(8, '0')}` },
    votes: seeds.map(({ goodreads, ...seed }) => ({ seed, position: 0, ...(goodreads ? { source: 'goodreads' } : {}) })),
    against: [],
    score,
    parts: { similar: 0, genre: 0, rating: 0, curated: 0, ...parts },
    lane: null,
    awards: [],
  } as unknown as Pick;
}

describe('taste fit', () => {
  it("matches only a pick with a For you score and the reader's readers or a close feel behind it", () => {
    expect(isTasteMatch(pick('A', 60, { similar: 0.4 }))).toBe(true);
    expect(isTasteMatch(pick('B', 60, { feel: 0.7 }))).toBe(true);
    expect(isTasteMatch(pick('C', 60, { curated: 1 }))).toBe(false);
    expect(isTasteMatch(pick('D', 20, { similar: 0.9 }))).toBe(false);
  });

  it('does not count sharing a saved list with a liked book as a match', () => {
    const shared = pick('E', 60, { similar: 0.2 }, [{ title: 'Liked', weight: 1 }]);
    shared.votes[0].storedList = true;
    expect(isTasteMatch(shared)).toBe(false);
  });

  it('saves matches by work key and ASIN, with the seed most votes came from', () => {
    const fit = tasteFit([
      pick('Mistborn Era', 72.4, { similar: 0.5 }, [
        { title: 'Mistborn', weight: 1 },
        { title: 'Elantris', weight: 0.3 },
        { title: 'Warbreaker', weight: 2, goodreads: true },
      ]),
      pick('Not It', 70, { curated: 1 }),
    ]);
    const key = shownWorkKey({ title: 'Mistborn Era', authors: ['Author'] });
    expect(fitOf(fit, { workKey: key, audibleId: null })).toEqual({ score: 72, by: 'Mistborn' });
    expect(fitOf(fit, { workKey: 'other', audibleId: 'B000000012' })).toEqual({ score: 72 });
    expect(fitOf(fit, { workKey: shownWorkKey({ title: 'Not It', authors: ['Author'] }), audibleId: null })).toBeUndefined();
    expect(fitOf(undefined, { workKey: key, audibleId: null })).toBeUndefined();
  });

  it('counts a saved match on a Latest card only from the Latest bar', () => {
    const fit = { scores: { 'w:low': 40, 'w:high': 45 }, by: {} };
    expect(fitOf(fit, { workKey: 'low', audibleId: null })).toBeUndefined();
    expect(fitOf(fit, { workKey: 'high', audibleId: null })).toEqual({ score: 45 });
  });

  it('saves signed list affinity by ID and gives zero or missing affinity no lift', () => {
    const fit = tasteFit(
      [],
      new Map([
        ['web:liked', 0.2],
        ['web:disliked', -0.2],
        ['web:neutral', 0],
      ]),
    );
    expect(fit.lists).toEqual({ 'web:liked': 0.2, 'web:disliked': -0.2 });
    expect(listLift(fit, 'web:liked')).toBeCloseTo(0.1);
    expect(listLift(fit, 'web:disliked')).toBeCloseTo(-0.1);
    expect(listLift(fit, 'web:neutral')).toBe(0);
    expect(tasteFit([])).toEqual({ scores: {}, by: {} });
    expect(listLift(tasteFit([]), 'web:liked')).toBe(0);
    expect(listLift(undefined, 'web:liked')).toBe(0);
  });

  it('caps how far affinity can move a Latest card in either direction', () => {
    const fit = tasteFit(
      [],
      new Map([
        ['liked', 2],
        ['disliked', -2],
      ]),
    );
    expect(listLift(fit, 'liked')).toBeCloseTo(0.2);
    expect(listLift(fit, 'disliked')).toBeCloseTo(-0.2);
  });
});
