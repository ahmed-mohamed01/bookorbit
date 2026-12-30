import { describe, expect, it, vi } from 'vitest';

import { unmatchedAwardItem } from '../awards/award-matcher.service';
import { indexAwardMentions } from '../awards/award-mentions.service';
import type { AwardItem } from '../awards/award-store.repository';
import type { AwardCatalogYear } from '../awards/award-year';
import type { ListBook } from '../lists/list-book';
import type { StoredList } from '../lists/list-store.repository';
import { communityListSources, detailedHighlyRecommended, highlyRecommended, recommendedSources, savedCommunityLists } from './highly-recommended';

function book(title: string): ListBook {
  return { title, authors: ['Anna Smith'], seriesName: null, seriesIndex: null };
}

function list(source: StoredList['source'], year: number, ...books: ListBook[]): StoredList {
  return {
    listId: source === 'npr' ? `npr:${year}:sff` : source === 'goodreads_choice' ? `goodreads-choice:${year}:fantasy` : `${source}:${year}`,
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
  it('links Highly recommended to catalog categories and the Guardian publication year', () => {
    const shared = book('Shared Recommendation');
    const lists = [
      list('npr', 2020, shared),
      list('goodreads_choice', 2021, shared),
      { ...list('guardian', 2022, shared), year: 2021, publishedAt: '2022-01-03T00:00:00Z' },
      {
        ...list('hardcover', 2023, shared),
        listId: 'hardcover:trending',
        year: null,
      },
    ];
    const { items } = highlyRecommended(lists, indexAwardMentions([]));
    expect(items[0].signals?.map((signal) => signal.kind === 'list' && signal.link)).toEqual([
      { kind: 'list', list: 'guardian', key: 'guardian', year: 2022 },
      { kind: 'list', list: 'goodreads_choice', key: 'goodreads_choice:fantasy', year: 2021 },
      { kind: 'list', list: 'npr', key: 'npr:sff', year: 2020 },
      { kind: 'list', list: 'hardcover', key: 'hardcover:trending', year: null },
    ]);
  });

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

  it('counts distinct community list IDs without adding to the sources on cards', () => {
    const work = book('Porcelain Moon');
    const variant = book('The Porcelain Moon');
    const web = { ...list('web', 2025, work, variant), listId: 'web:quiet-books:2025' };
    const lists = [
      list('npr', 2025, work),
      list('goodreads_choice', 2025, work),
      list('goodreads_shelf', 2025, work),
      web,
      { ...web, listId: 'web:quiet-books:2026' },
    ];
    const mentions = indexAwardMentions([]);
    expect(communityListSources(lists)([work, variant])).toBe(2);
    expect(recommendedSources(lists, mentions)([work])).toEqual(['NPR 2025', 'Goodreads Choice 2025']);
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

describe('detailedHighlyRecommended', () => {
  const shared = book('Three Awards');
  const years = [award('hugo', 2001, shared, 'nominee'), award('nebula', 2002, shared, 'winner'), award('world_fantasy', 2003, shared, 'nominee')];
  const saved = (coverUrl: string | null, extra: Partial<AwardItem> = {}, details: Partial<AwardItem['item']> = {}): AwardItem => ({
    item: { ...unmatchedAwardItem({ ...shared, result: 'winner' }), coverUrl, ...details },
    matched: true,
    ...extra,
  });
  const awards = (items: AwardItem[], catalog = years) => ({
    lookup: vi.fn().mockResolvedValue(indexAwardMentions(catalog)),
    details: vi.fn().mockResolvedValue(items),
  });

  it('shows the cover and details an award year saved for a book known from awards alone', async () => {
    const details = { year: 2000, description: 'About it' };
    const source = awards([saved('https://covers.example/real.jpg', { coverChecked: 3 }, { ...details, audibleId: 'B000000001' })]);
    const { items } = await detailedHighlyRecommended([], source);
    expect(items).toMatchObject([{ title: 'Three Awards', coverUrl: 'https://covers.example/real.jpg', audibleId: null, ...details }]);
    expect(items[0].sources).toHaveLength(3);
    expect(source.details).toHaveBeenCalledWith(['Three Awards']);
  });

  it('prefers a cover judged real and leaves out a Google cover that was not judged', async () => {
    const google = 'https://books.google.com/books/content?id=x';
    const covers = [saved('https://covers.example/waiting.jpg'), saved('https://covers.example/real.jpg', { coverChecked: 3 })];
    expect((await detailedHighlyRecommended([], awards(covers))).items[0].coverUrl).toBe('https://covers.example/real.jpg');
    expect((await detailedHighlyRecommended([], awards([saved(google)]))).items[0].coverUrl).toBeNull();
  });

  it('leaves out a cover that another award year judged a placeholder', async () => {
    const tiny = 'https://covers.example/tiny.jpg';
    const entries = [saved(null, { coverChecked: 3, rejectedCovers: [tiny] }), saved(tiny)];
    expect((await detailedHighlyRecommended([], awards(entries))).items[0].coverUrl).toBeNull();
    const withReal = [...entries, saved('https://covers.example/waiting.jpg')];
    expect((await detailedHighlyRecommended([], awards(withReal))).items[0].coverUrl).toBe('https://covers.example/waiting.jpg');
  });

  it('fills a list book without a cover and keeps the cover a list gave', async () => {
    const source = awards([saved('https://covers.example/award.jpg', { coverChecked: 3 })]);
    expect((await detailedHighlyRecommended([list('npr', 2003, shared)], source)).items[0].coverUrl).toBe('https://covers.example/award.jpg');
    const covered = list('npr', 2003, { ...shared, coverUrl: 'https://covers.example/list.jpg' });
    expect((await detailedHighlyRecommended([covered], source)).items[0].coverUrl).toBe('https://covers.example/list.jpg');
  });

  it("does not give a book the details of another author's book of the same title", async () => {
    const other = saved('https://covers.example/other.jpg', { coverChecked: 3 }, { authors: ['Someone Else'] });
    expect((await detailedHighlyRecommended([], awards([other]))).items[0].coverUrl).toBeNull();
  });
});

describe('recommendedSources', () => {
  it('names each award body and list source once, under every name the book goes by', () => {
    const first = book('Ash One');
    const later = book('Ash Two');
    const lists = [list('npr', 2019, first), list('npr', 2020, first), list('guardian', 2022, first), list('goodreads_choice', 2021, later)];
    const mentions = indexAwardMentions([award('hugo', 2020, later, 'winner'), award('hugo', 2021, later, 'nominee')]);
    const sourcesOf = recommendedSources(lists, mentions);
    expect(sourcesOf([first])).toHaveLength(2);
    expect(sourcesOf([later])).toHaveLength(2);
    expect(new Set(sourcesOf([first, later, first])).size).toBe(4);
    expect(sourcesOf([first, later])).toHaveLength(4);
    expect(sourcesOf([{ title: 'Ash One', authors: ['Somebody Else'] }])).toEqual([]);
  });
});

describe('savedCommunityLists', () => {
  const at = new Date('2026-06-01');
  const named = (source: StoredList['source'], listId: string) => ({ ...list(source, 2026, book('Quiet Signal')), listId });
  const stored = [named('web', 'web:quiet:2026'), named('web', 'reddit:like:abc'), named('book_clubs', 'club:other:2026')];
  const store = { forEvaluation: () => Promise.resolve(stored), goodreadsEnabled: () => Promise.resolve(true) };
  const ids = async (settings: unknown) =>
    (await savedCommunityLists(store, { get: () => Promise.resolve(settings as never) }, at)).map(({ listId }) => listId);

  it('leaves out web lists while an admin has them off', async () => {
    expect(await ids({ enabled: true })).toEqual(['web:quiet:2026', 'reddit:like:abc', 'club:other:2026']);
  });

  it('leaves Collider out while it is off, and counts all of its lists as one', async () => {
    const collider = ['a', 'b'].map((id) => ({ ...named('web', `web:${id}`), url: `https://collider.com/${id}/` }));
    const both = { ...store, forEvaluation: () => Promise.resolve([...stored, ...collider]) };
    const read = (on: boolean) => savedCommunityLists(both, { get: () => Promise.resolve({ enabled: true, collider: on } as never) }, at);
    expect(await read(false)).toHaveLength(3);
    const lists = await read(true);
    expect(lists).toHaveLength(5);
    expect(communityListSources(lists.slice(3))([lists[0].books[0]])).toBe(1);
  });

  it('keeps reddit lists while web lists are off, as they have no switch of their own', async () => {
    expect(await ids({ enabled: false })).toEqual(['reddit:like:abc', 'club:other:2026']);
    expect(await ids(undefined)).toEqual(['reddit:like:abc', 'club:other:2026']);
  });
});
