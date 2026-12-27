import { describe, expect, it } from 'vitest';

import type { TierSeries } from './tier-data';
import { scoreTiers, tierEvidenceWeight, tierStats } from './tier-score';
import { matchTierProfile, tierMatches } from './tier-matching';
import type { PoolMember } from '../pipeline/taste-pool';

const series: TierSeries[] = ['Copper', 'Tin', 'Silver', 'Gold', 'Nickel', 'Lead'].map((title, i) => ({
  id: String(i),
  title,
  author: 'A. Writer',
  slug: title.toLowerCase(),
}));
const profile = [
  { column: 0, verdict: 1 },
  { column: 1, verdict: 1 },
  { column: 2, verdict: -1 },
];
const excluded = new Set([0, 1, 2, 4, 5]);
const positive = [1, 1, 7, 1, 7, 7];
const negative = [7, 7, 1, 7, 1, 1];
const balancedLists = () => Array.from({ length: 8 }, (_, i) => Uint8Array.from(i < 4 ? positive : negative));

describe('tier evidence weight', () => {
  it.each([
    { agreeingHigh: 4, score: 0.5, weight: 4 / 15 },
    { agreeingHigh: 8, score: 0.5, weight: 8 / 15 },
    { agreeingHigh: 15, score: 0.5, weight: 1 },
    { agreeingHigh: 8, score: 0.35, weight: (8 / 15) * 0.25 },
    { agreeingHigh: 8, score: 0.4, weight: (8 / 15) * 0.5 },
    { agreeingHigh: 30, score: 0.4, weight: 0.5 },
    { agreeingHigh: 30, score: 0.7, weight: 1 },
  ])('scales the vote for $agreeingHigh agreeing readers and score $score', ({ agreeingHigh, score, weight }) => {
    expect(tierEvidenceWeight({ agreeingHigh, score, base: 0.3 })).toBeCloseTo(weight);
  });
});

describe('tier scoring', () => {
  it('uses population standard deviation, a shrunken base and only positive reader weights', () => {
    const stats = tierStats({ series, lists: balancedLists(), ratings: 48 });
    const result = scoreTiers(stats, profile, excluded);
    const weight = (2 * Math.sqrt(2)) / 23;
    expect(result.matchedRatedSeries).toBe(3);
    expect(result.agreeingReaders).toBe(4);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({ series: series[3], base: 0, agreeingHigh: 4, reason: { columns: [0, 1], count: 4 } });
    expect(result.suggestions[0].score).toBeCloseTo((4 * weight) / (4 * weight + 1), 12);
  });

  it('uses the standard deviation floor and per-series base denominator', () => {
    const ratings = Uint8Array.from([6, 7, 0, 0, 0, 0]);
    const stats = tierStats({ series, lists: [ratings], ratings: 2 });
    expect(stats.lists[0].z(0.1)).toBeCloseTo(1 / 3);
    expect(stats.bases[0]).toBeCloseTo(1 / 18);
    expect(stats.bases[1]).toBeCloseTo(-1 / 18);
  });

  it('requires eight ratings and three matched profile series', () => {
    const lists = balancedLists();
    lists[7][3] = 0;
    expect(scoreTiers(tierStats({ series, lists, ratings: 47 }), profile, excluded).suggestions).toEqual([]);
    const stats = tierStats({ series, lists: balancedLists(), ratings: 48 });
    expect(scoreTiers(stats, profile.slice(0, 2), excluded)).toEqual({ matchedRatedSeries: 2, agreeingReaders: 0, suggestions: [] });
  });

  it('requires the same three readers to rate the suggestion and both named series S or A', () => {
    const lists = balancedLists();
    lists[0][0] = 3;
    lists[1][1] = 3;
    const [suggestion] = scoreTiers(tierStats({ series, lists, ratings: 48 }), profile, excluded).suggestions;
    expect(suggestion.agreeingHigh).toBe(4);
    expect(suggestion.reason).toBeUndefined();
    lists[1][1] = 2;
    const [withReason] = scoreTiers(tierStats({ series, lists, ratings: 48 }), profile, excluded).suggestions;
    expect(withReason.reason).toEqual({ columns: [0, 1], count: 3 });
  });
});

describe('tier series matching', () => {
  const tierSeries = [
    { id: 'iron', title: 'Iron Prince', author: "Bryce O'Connor and Luke Chmilenko", slug: 'iron-prince' },
    { id: 'other', title: 'Iron Prince', author: 'Other Author', slug: 'iron-prince-other' },
    { id: 'sequel', title: 'Fire and Song', author: "Bryce O'Connor", slug: 'fire-and-song' },
    { id: 'pool', title: 'Copper', author: 'A. Writer', slug: 'copper' },
  ];
  const matcher = tierMatches(tierSeries);
  const member: PoolMember = { title: 'Copper', authors: ['A Writer'], seriesName: 'Copper', audibleId: null, verdict: 1, weight: 1 };
  const owned = function* () {
    yield { title: 'Iron Prince', authors: ['Bryce O’Connor'], seriesName: 'Warformed: Stormweaver' };
    yield { title: 'Fire and Song', authors: ['Bryce O’Connor'], seriesName: 'Warformed: Stormweaver' };
  };

  it('excludes any owned book title and taste-pool work while keeping unrelated same-title series distinct', async () => {
    const result = await matchTierProfile(matcher, [member], [], owned());
    expect([...result.excluded].sort()).toEqual([0, 2, 3]);
    expect(result.profile).toEqual([{ column: 3, verdict: 1 }]);
  });

  it('uses an owned first book to match a pool series represented by a later volume', async () => {
    function* firstBook() {
      yield { title: 'Iron Prince', authors: ['Bryce O’Connor'], seriesName: 'Warformed: Stormweaver' };
    }
    const book = { ...member, title: 'Fire and Song', authors: ['Bryce O’Connor'], seriesName: 'Warformed: Stormweaver' };
    const result = await matchTierProfile(tierMatches(tierSeries.slice(0, 2)), [book], [], firstBook());
    expect(result.profile).toEqual([{ column: 0, verdict: 1 }]);
    expect([...result.excluded]).toEqual([0]);
  });

  it.each([
    ['The Mistborn Saga', 'The Mistborn Saga: The Original Trilogy'],
    ['Mistborn', 'Mistborn [Dramatized Adaptation]'],
    ['Mistborn, Era 2: Wax & Wayne', 'The Mistborn Saga : Wax & Wayne'],
    ['Mistborn, Book 2', 'The Mistborn Cycle - Wax & Wayne (Graphic Audio)'],
    ['Mistborn Saga Wax & Wayne', 'The Mistborn Saga: Wax & Wayne [Dramatized Adaptation] (Graphic Audio)'],
  ])('excludes %s from ownership of %s', async (title, seriesName) => {
    const matcher = tierMatches([{ id: 'mistborn', title, author: 'Brandon Sanderson', slug: 'mistborn' }]);
    const book = { title: 'The Well of Ascension', authors: ['Brandon Sanderson'], seriesName };
    const result = await matchTierProfile(matcher, [], [], [book]);
    expect(result.excluded).toEqual(new Set([0]));
  });

  it('excludes a taste-pool parent without adding it to the profile through a direct match or owned alias', async () => {
    const matcher = tierMatches([{ id: 'mistborn', title: 'Mistborn, Era 2: Wax & Wayne', author: 'Brandon Sanderson', slug: 'mistborn' }]);
    const book = { ...member, title: 'The Alloy of Law', authors: ['Brandon Sanderson'], seriesName: 'The Mistborn Saga : Wax & Wayne' };
    for (const ownedBooks of [[], [{ ...book, title: 'Shadows of Self' }]]) {
      const result = await matchTierProfile(matcher, [book], [], ownedBooks);
      expect(result.profile).toEqual([]);
      expect(result.excluded).toEqual(new Set([0]));
    }
  });

  it('keeps same-parent series by other authors and unrelated series that share a prefix', async () => {
    const matcher = tierMatches([
      { id: 'mistborn', title: 'Mistborn, Era 2: Wax & Wayne', author: 'Other Author', slug: 'mistborn-other' },
      { id: 'cradle', title: 'Cradle', author: 'Will Wight', slug: 'cradle' },
    ]);
    const result = await matchTierProfile(
      matcher,
      [],
      [],
      [
        { title: 'The Alloy of Law', authors: ['Brandon Sanderson'], seriesName: 'The Mistborn Saga : Wax & Wayne' },
        { title: 'First Book', authors: ['Other Author'], seriesName: 'Cradle of Stars: The Original Trilogy' },
        { title: 'Second Book', authors: ['Will Wight'], seriesName: 'Cradle of Stars: The Original Trilogy' },
      ],
    );
    expect(result.excluded).toEqual(new Set());
  });
});
