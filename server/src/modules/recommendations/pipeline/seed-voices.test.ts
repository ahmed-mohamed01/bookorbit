import { describe, expect, it } from 'vitest';

import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { SeedList } from './pick-scoring';
import { seedVoices } from './seed-voices';

function seedList(rank: number, title: string, overrides: { unit?: number; authors?: string[]; series?: DiscoverTitle['series'] } = {}): SeedList {
  const authors = overrides.authors ?? [`Author of ${title}`];
  const match: DiscoverTitle = {
    asin: `B${String(rank).padStart(9, '0')}`,
    title,
    subtitle: null,
    authors,
    language: 'english',
    series: overrides.series ?? [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 0,
    rating: null,
    genres: [],
  };
  const seed = { title, authors, seriesName: null, audibleId: match.asin, rank, unit: overrides.unit ?? rank, weight: 1, lukewarm: false };
  return { seed, match, similar: [] };
}

describe('seedVoices', () => {
  it('gives each unrelated seed its own voice', () => {
    const lists = [seedList(1, 'One'), seedList(2, 'Two')];
    const voices = seedVoices(lists);
    expect(voices.get(1)).toBe(lists[0].seed);
    expect(voices.get(2)).toBe(lists[1].seed);
  });

  it('lets the best-ranked book speak for its unit, its series and the same series by a shared author', () => {
    const authors = ['Brandon Sanderson'];
    const series = (asin: string | null, index: string) => [{ asin, name: 'The Mistborn Saga', index }];
    const lists = [
      seedList(3, 'Hero of Ages', { authors, series: series('B1', '3') }),
      seedList(1, 'Final Empire', { authors, series: series('B1', '1') }),
      seedList(2, 'Well of Ascension', { authors, series: series(null, '2') }),
      seedList(4, 'Same unit', { unit: 3 }),
      seedList(5, 'Mistborn by another author', { series: series(null, '1') }),
    ];
    const voices = seedVoices(lists);
    expect([1, 2, 3, 4, 5].map((rank) => voices.get(rank)?.title)).toEqual([
      'Final Empire',
      'Final Empire',
      'Final Empire',
      'Final Empire',
      'Mistborn by another author',
    ]);
  });

  it('is empty without seeds', () => {
    expect(seedVoices([]).size).toBe(0);
  });
});
