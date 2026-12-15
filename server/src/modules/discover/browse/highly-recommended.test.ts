import { describe, expect, it } from 'vitest';

import { indexAwardMentions } from '../awards/award-mentions.service';
import type { AwardCatalogYear } from '../awards/award-year';
import type { ListBook } from '../lists/list-book';
import type { StoredList } from '../lists/list-store.repository';
import { highlyRecommended } from './highly-recommended';

function book(title: string): ListBook {
  return { title, authors: ['Anna Smith'], seriesName: null, seriesIndex: null };
}

function list(source: StoredList['source'], year: number, ...books: ListBook[]): StoredList {
  return {
    listId: `${source}:${year}`,
    source,
    title: `${source} ${year}`,
    lane: null,
    year: source === 'guardian' ? null : year,
    publishedAt: source === 'guardian' ? `${year}-12-01T00:00:00Z` : null,
    url: '',
    books,
    details: [],
    refreshedAt: new Date('2026-12-13'),
  };
}

function award(awardId: AwardCatalogYear['awardId'], year: number, work: ListBook, result: 'winner' | 'nominee'): AwardCatalogYear {
  return { awardId, year, books: [{ ...work, result }] };
}

describe('highlyRecommended', () => {
  it('counts two NPR years as one source', () => {
    const shared = book('Same List Twice');
    const lists = [list('npr', 2019, shared), list('npr', 2020, shared), list('goodreads_choice', 2020, shared)];
    expect(highlyRecommended(lists, indexAwardMentions([])).items).toEqual([]);
  });

  it('counts an award once across years and results and ignores Goodreads shelves', () => {
    const shared = book('Same Award Twice');
    const mentions = indexAwardMentions([award('hugo', 2015, shared, 'nominee'), award('hugo', 2016, shared, 'winner')]);
    const lists = [list('npr', 2016, shared), list('goodreads_shelf', 2016, shared)];
    expect(highlyRecommended(lists, mentions).items).toEqual([]);
  });

  it('combines matching work variants and labels each source once', () => {
    const shared = book('The Common Thread');
    const variant = { ...book('Common Thread: A Novel'), authors: ['A Pen Name', 'Anna Smith'] };
    const mentions = indexAwardMentions([award('hugo', 2016, shared, 'nominee')]);
    const lists = [list('guardian', 2016, variant), list('npr', 2015, shared), list('npr', 2016, shared)];
    expect(highlyRecommended(lists, mentions)).toMatchObject({
      id: 'highly_recommended',
      kind: 'highly_recommended',
      source: 'top_picks',
      items: [{ sources: ['Hugo nominee 2016', 'NPR 2016', 'Guardian 2016'] }],
    });
  });

  it('orders by source count, then newest mention, and labels the newest result of greatest strength', () => {
    const four = book('Four Sources');
    const newer = book('Newer Three Sources');
    const older = book('Older Three Sources');
    const mentions = indexAwardMentions([
      award('hugo', 2014, four, 'winner'),
      award('hugo', 2015, four, 'winner'),
      award('hugo', 2020, four, 'nominee'),
      award('hugo', 2017, newer, 'winner'),
      award('hugo', 2025, newer, 'nominee'),
      award('hugo', 2024, older, 'nominee'),
    ]);
    const lists = [
      list('npr', 2016, older, four, newer),
      list('guardian', 2016, four, newer, older),
      list('goodreads_choice', 2018, four),
      list('goodreads_choice', 2020, four),
    ];

    const { items } = highlyRecommended(lists, mentions);
    expect(items.map(({ title, sources }) => [title, sources])).toEqual([
      ['Four Sources', ['Hugo winner 2015', 'Goodreads Choice 2020', 'NPR 2016', 'Guardian 2016']],
      ['Newer Three Sources', ['Hugo winner 2017', 'NPR 2016', 'Guardian 2016']],
      ['Older Three Sources', ['Hugo nominee 2024', 'NPR 2016', 'Guardian 2016']],
    ]);
  });

  it('ranks by the newest valid mention when a list publication date is invalid', () => {
    const newer = book('Albatross');
    const older = book('Zebra');
    const lists = [
      { ...list('guardian', 2025, newer), publishedAt: 'invalid date' },
      list('guardian', 2024, older),
      list('npr', 2025, newer),
      list('npr', 2024, older),
      list('goodreads_choice', 2020, older, newer),
    ];

    const { items } = highlyRecommended(lists, indexAwardMentions([]));
    expect(items.map(({ title }) => title)).toEqual(['Albatross', 'Zebra']);
    expect(items[0].sources).toEqual(['NPR 2025', 'Goodreads Choice 2020', 'Guardian']);
  });

  it('counts the Audie categories as one source', () => {
    const shared = book('One Audie');
    const mentions = indexAwardMentions([
      award('audie_year', 2026, shared, 'nominee'),
      award('audie_fantasy', 2026, shared, 'winner'),
      award('hugo', 2026, shared, 'nominee'),
    ]);
    expect(highlyRecommended([], mentions, 2).items).toMatchObject([
      { title: 'One Audie', sources: ['Audie Fantasy winner 2026', 'Hugo nominee 2026'] },
    ]);
    expect(highlyRecommended([], mentions).items).toEqual([]);
  });

  it('includes a work with three distinct awards on its own', () => {
    const shared = book('Three Awards');
    const mentions = indexAwardMentions([
      award('hugo', 2001, shared, 'nominee'),
      award('nebula', 2002, shared, 'winner'),
      award('world_fantasy', 2003, shared, 'nominee'),
    ]);
    expect(highlyRecommended([], mentions).items).toMatchObject([
      { title: 'Three Awards', sources: ['Nebula winner 2002', 'World Fantasy nominee 2003', 'Hugo nominee 2001'] },
    ]);
  });
});
