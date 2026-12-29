import { describe, expect, it } from 'vitest';

import { MAX_SEEDS_PER_SERIES } from '../discover.constants';
import type { SeedList } from '../pipeline/pick-scoring';
import type { Seed } from '../pipeline/seed-selection';
import { TasteMembers } from './taste-members';
import { seedPasses, tasteSeedPasses, type SeedPass } from './taste-seeds';
import { ownWork, savedTaste, seedList, seedOf } from './testing';

/** Goes through the passes as the build does. */
function chosen(passes: SeedPass[], accepted: SeedList[], most: number, usable: (seed: Seed) => boolean = () => true): string[] {
  const tried = new Set<Seed>();
  for (const { perSeries, order } of passes) {
    for (const seed of order) {
      if (accepted.length === most) break;
      if (tried.has(seed) || accepted.filter((list) => list.seed.unit === seed.unit).length >= perSeries) continue;
      tried.add(seed);
      if (usable(seed)) accepted.push(seedList(seed));
    }
  }
  return accepted.map(({ seed }) => seed.title);
}

describe('starting books', () => {
  const loud = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'];
  const quiet = ['Q1', 'Q2', 'Q3'];
  const eligible = [...loud, ...quiet].map((title, i) => seedOf(title, i));
  const members = new TasteMembers([savedTaste('loud', loud), savedTaste('quiet', quiet)]);

  it('are tried strongest first, one of each series before a second, when there are no tastes', () => {
    const second = seedOf('L1 again', 9, { unit: 0 });
    const passes = seedPasses([eligible[0], second, ...eligible.slice(1)]);
    expect(passes).toHaveLength(MAX_SEEDS_PER_SERIES);
    expect(chosen(passes, [], 30)).toEqual([...loud, ...quiet, 'L1 again']);
  });

  it('give each shown taste two of its own, in turn, and the rest by strength', () => {
    const accepted: SeedList[] = [];
    expect(chosen(tasteSeedPasses(eligible, accepted, members, [0, 1]), accepted, 6)).toEqual(['L1', 'Q1', 'L2', 'Q2', 'L3', 'L4']);
  });

  it('try the taste’s next book when one has no match, and leave a hidden taste to its strength', () => {
    const accepted: SeedList[] = [];
    const usable = ({ title }: Seed) => title !== 'Q1';
    expect(chosen(tasteSeedPasses(eligible, accepted, members, [0, 1]), accepted, 5, usable)).toEqual(['L1', 'Q2', 'L2', 'Q3', 'L3']);
    const shown: SeedList[] = [];
    expect(chosen(tasteSeedPasses(eligible, shown, members, [0]), shown, 5)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5']);
  });

  it('count a book that is in two tastes for both, and stop when a taste has no more', () => {
    const both = new TasteMembers([savedTaste('a', ['L1', 'L2']), savedTaste('b', ['Q1'], { also: [{ ...ownWork('L1'), nearness: 1 }] })]);
    const accepted: SeedList[] = [];
    expect(chosen(tasteSeedPasses(eligible, accepted, both, [0, 1]), accepted, 4)).toEqual(['L1', 'L2', 'Q1', 'L3']);
  });
});

describe('TasteMembers', () => {
  it('knows a book by its key, as the same work, or as a volume of the series', () => {
    const series = ownWork('Ash One', { seriesName: 'Ash', authors: ['A Writer'] });
    const members = new TasteMembers([savedTaste('a', ['Lone']), savedTaste('b', [], { core: [series] })]);
    expect([...members.of(ownWork('Lone'))]).toEqual([0]);
    expect([...members.of({ title: 'Lone: A Novel', authors: ['Author of Lone'] })]).toEqual([0]);
    expect([...members.of({ title: 'Ash Two', authors: ['A Writer'], seriesName: 'Ash' })]).toEqual([1]);
    expect([...members.of({ title: 'Ash Two', authors: ['Somebody Else'], seriesName: 'Ash' })]).toEqual([]);
    expect([...members.of(ownWork('Unknown'))]).toEqual([]);
  });
});
