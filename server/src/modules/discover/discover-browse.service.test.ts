import { EMPTY_CONTENT_FILTER_RULES, type DiscoverItem, type DiscoverItemSentiment } from '@bookorbit/types';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { PermissionService } from '../../common/services/permission.service';
import type { RequestUser } from '../../common/types/request-user';
import { unmatchedAwardItem } from './awards/award-matcher.service';
import { indexAwardMentions } from './awards/award-mentions.service';
import type { AwardCatalogService } from './awards/award-catalog.service';
import type { AwardStoreRepository } from './awards/award-store.repository';
import { normalizeSettings } from './browse/browse-settings';
import { DiscoverBrowseService, SHARED_ROWS_TTL_MS } from './browse/discover-browse.service';
import type { DiscoverOwnershipRepository } from './discover-ownership.repository';
import { DiscoverOwnershipService } from './discover-ownership.service';
import type { DiscoverLearningRepository } from './discover-learning.repository';
import type { DiscoverStoreRepository } from './discover-store.repository';
import { DiscoverService } from './discover.service';
import { rawItem } from './lists/list-ranking';
import type { StoredList } from './lists/list-store.repository';

const user = { id: 42, contentFilters: EMPTY_CONTENT_FILTER_RULES } as RequestUser;
const list = (count: number): StoredList => ({
  listId: 'npr:2025:sff',
  source: 'npr',
  lane: 'science_fiction',
  title: 'NPR Books We Love 2025: Sci-fi & fantasy',
  year: 2025,
  publishedAt: null,
  url: 'https://apps.npr.org/best-books/',
  books: Array.from({ length: count }, (_, i) => ({
    title: `Book ${i + 1}`,
    authors: ['Author'],
    seriesName: null,
    seriesIndex: null,
  })),
  details: [],
  refreshedAt: new Date(),
});

function setup(count = 38) {
  const saved = list(count);
  const settings = { get: vi.fn().mockResolvedValue(normalizeSettings(null)) };
  const lists = {
    browse: vi.fn().mockResolvedValue([saved]),
    current: vi.fn().mockResolvedValue([]),
    goodreadsEnabled: vi.fn().mockResolvedValue(true),
  };
  const mentions = { lookup: vi.fn().mockResolvedValue(indexAwardMentions([])), details: vi.fn().mockResolvedValue([]) };
  const guardian = { enabled: false };
  const libraries = { findAccessibleLibraryIds: vi.fn().mockResolvedValue([7, 8]) };
  const candidates = vi
    .fn<DiscoverOwnershipRepository['candidates']>()
    .mockImplementation((_items, ids) =>
      Promise.resolve(
        ids.includes(8)
          ? [{ bookId: 11, title: 'Book 1', subtitle: null, authors: ['Author'], isbn13: null, audibleId: null, formats: ['epub'] }]
          : [],
      ),
    );
  const permissions = { userHas: () => false } as unknown as PermissionService;
  const ownership = new DiscoverOwnershipService(
    { candidates } as unknown as DiscoverOwnershipRepository,
    libraries,
    {
      checkAvailability: vi.fn(),
    },
    permissions,
  );
  const store = {
    getState: vi.fn().mockResolvedValue(null),
    markViewed: vi.fn(),
    markDue: vi.fn(),
    requestBuild: vi.fn(),
    dismissals: vi.fn().mockResolvedValue([]),
    addDismissal: vi.fn(),
    removeDismissal: vi.fn(),
    likes: vi.fn().mockResolvedValue([]),
    addLike: vi.fn(),
    removeLike: vi.fn(),
  } satisfies Pick<
    DiscoverStoreRepository,
    'getState' | 'markViewed' | 'markDue' | 'requestBuild' | 'dismissals' | 'addDismissal' | 'removeDismissal' | 'likes' | 'addLike' | 'removeLike'
  >;
  const awards = { current: vi.fn<AwardStoreRepository['current']>().mockResolvedValue([]) };
  const catalog = { list: vi.fn<AwardCatalogService['list']>(), years: vi.fn<AwardCatalogService['years']>() };
  const learning = {
    rateNext: vi.fn<DiscoverLearningRepository['rateNext']>().mockResolvedValue([{ bookId: 12, title: 'Another book', authors: ['Author'] }]),
    exposures: vi.fn().mockResolvedValue(() => 1),
    visibleBookIds: vi.fn().mockResolvedValue(new Set()),
    knownWorks: vi.fn().mockResolvedValue({ ids: new Map([[11, true]]), titles: new Map() }),
    recordServed: vi.fn(),
    skipRate: vi.fn(),
    clearExposure: vi.fn(),
  };
  const discover = new DiscoverService(
    store,
    { getConfig: () => Promise.resolve({ audible: { enabled: true } }) },
    ownership,
    awards,
    catalog,
    mentions,
    learning,
    lists,
  );
  const forItems = vi.fn((items: Pick<DiscoverItem, 'workKey' | 'title'>[]) =>
    Promise.resolve(
      new Map<string, DiscoverItemSentiment>(
        items.filter(({ title }) => title === 'Book 1').map(({ workKey }) => [workKey, { readersPositive: 85, critics: 'positive' as const }]),
      ),
    ),
  );
  const service = new DiscoverBrowseService(discover, settings, lists, mentions, guardian, libraries, { forItems });
  return { service, settings, saved, lists, mentions, guardian, store, candidates, forItems, awards, learning };
}

describe('DiscoverBrowseService', () => {
  const browseQuery = { page: 1, sort: 'newest', q: '' } as const;

  it('caps browse rows and annotates sentiment once for the items returned', async () => {
    const { service, forItems, lists } = setup();
    const result = await service.browse(user, browseQuery);
    expect(result.headers[0]).toMatchObject({ id: 'npr:2025:sff', source: 'npr', total: 38 });
    expect(result.headers[0].items).toHaveLength(8);
    expect(result.offered).toEqual({ sources: ['for_you', 'top_picks', 'npr', 'goodreads'], awards: [] });
    expect(forItems).toHaveBeenCalledOnce();
    expect(forItems.mock.calls[0][0]).toHaveLength(8);
    expect(result.headers[0].items[0].sentiment).toEqual({ readersPositive: 85, critics: 'positive' });
    expect(result.headers[0].items[1]).not.toHaveProperty('sentiment');
    expect(lists.current).not.toHaveBeenCalled();
  });

  it('shows the saved cover of a Highly recommended book known from awards alone', async () => {
    const { service, mentions } = setup();
    const book = { title: 'Three Awards', authors: ['Author'], result: 'nominee' as const };
    mentions.lookup.mockResolvedValue(
      indexAwardMentions([
        { awardId: 'hugo', year: 2001, books: [book] },
        { awardId: 'nebula', year: 2002, books: [book] },
        { awardId: 'world_fantasy', year: 2003, books: [book] },
      ]),
    );
    mentions.details.mockResolvedValue([
      { item: { ...unmatchedAwardItem(book), coverUrl: 'https://covers.example/real.jpg' }, matched: true, coverChecked: 3 },
    ]);
    const { pinned } = await service.browse(user, browseQuery);
    expect(pinned.find(({ id }) => id === 'highly_recommended')?.items).toMatchObject([
      { title: 'Three Awards', coverUrl: 'https://covers.example/real.jpg' },
    ]);
  });

  it('reads the saved lists once for every reader within five minutes', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-12T12:00:00Z') });
    try {
      const { service, lists } = setup();
      await service.browse(user, browseQuery);
      await service.browse(user, { ...browseQuery, page: 2 });
      await service.header(user, 'npr:2025:sff', { page: 1 });
      expect(lists.browse).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(SHARED_ROWS_TTL_MS);
      await service.browse(user, browseQuery);
      expect(lists.browse).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers Hardcover, with a header for each of its lists, once Hardcover lists are stored', async () => {
    const { service, lists, saved } = setup(12);
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, source: 'hardcover', listId: 'hardcover:trending', title: 'Hardcover: trending this month', year: null, lane: null },
      { ...saved, source: 'hardcover', listId: 'hardcover-list:3', title: 'Hardcover list: Cozy reads', year: null, lane: null },
    ]);
    const result = await service.browse(user, browseQuery);
    expect(result.offered.sources).toEqual(['for_you', 'top_picks', 'npr', 'goodreads', 'hardcover']);
    expect(result.headers.filter(({ source }) => source === 'hardcover').map(({ id }) => id)).toEqual(['hardcover-list:3', 'hardcover:trending']);
  });

  it('returns the legacy learning summary on the first browse page only', async () => {
    const { service, store, lists, saved, learning } = setup();
    lists.browse.mockResolvedValue(Array.from({ length: 21 }, (_, i) => ({ ...saved, listId: `npr:${2025 - i}:sff`, year: 2025 - i })));
    store.getState.mockResolvedValue({
      state: 'ready',
      sections: [],
      summary: {
        weights: {},
        events: [
          { kind: 'finished', title: 'Visible book', bookId: 5 },
          { kind: 'finished', title: 'Hidden book', bookId: 6 },
        ],
      },
    });
    learning.visibleBookIds.mockResolvedValue(new Set([5]));

    expect(await service.browse(user, browseQuery)).toMatchObject({ learned: [{ kind: 'finished', title: 'Visible book' }] });
    expect(await service.browse(user, { ...browseQuery, page: 2 })).not.toHaveProperty('learned');
    expect(learning.visibleBookIds).toHaveBeenCalledExactlyOnceWith(user, [5, 6]);
  });

  it('returns all 38 books on the first Show all page', async () => {
    const { service, forItems } = setup();
    const result = await service.header(user, 'npr:2025:sff', { page: 1 });
    expect(result).toMatchObject({ page: 1, pageCount: 1, header: { total: 38 } });
    expect(result.header.items).toHaveLength(38);
    expect(forItems).toHaveBeenCalledOnce();
    expect(forItems.mock.calls[0][0]).toHaveLength(38);
    expect(result.header.items[0].sentiment).toMatchObject({ readersPositive: 85 });
  });

  it('searches Show all within a header, pages by 50 and rejects an unknown header', async () => {
    const { service } = setup(65);
    const first = await service.header(user, 'npr:2025:sff', { page: 1 });
    expect(first.header.items).toHaveLength(50);
    const last = await service.header(user, 'npr:2025:sff', { page: 9 });
    expect(last).toMatchObject({ page: 2, pageCount: 2, header: { total: 65 } });
    expect(last.header.items).toHaveLength(15);
    const searched = await service.header(user, 'npr:2025:sff', { page: 2, q: 'BOOK 65' });
    expect(searched).toMatchObject({ page: 1, pageCount: 1, header: { total: 1, items: [{ title: 'Book 65' }] } });
    await expect(service.header(user, 'unrecognized', { page: 1 })).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['browse', 'Show all'])('skips personal pick exposures during %s search', async (view) => {
    const { service, saved, store, learning } = setup(12);
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt: new Date(),
      sections: [{ id: 'for-you', kind: 'for_you', title: 'For you', items: saved.books.map((book, i) => rawItem(saved, book, i)) }],
    });
    const personalRow = async (q: string) =>
      view === 'browse'
        ? (await service.browse(user, { ...browseQuery, q })).pinned.find(({ id }) => id === 'for-you')
        : (await service.header(user, 'for-you', { page: 1, q })).header;

    expect(await personalRow(' Book 12 ')).toMatchObject({ total: 1, items: [{ title: 'Book 12' }] });
    expect(learning.recordServed).not.toHaveBeenCalled();

    expect(await personalRow(' ')).toMatchObject({ total: 12 });
    expect(learning.recordServed).toHaveBeenCalledOnce();
  });

  it('returns no headers, pinned rows or rate-next strip when every tab is off', async () => {
    const { service, settings, saved, store, guardian, awards } = setup(12);
    const now = new Date();
    guardian.enabled = true;
    awards.current.mockResolvedValue([
      {
        awardId: 'hugo',
        year: now.getUTCFullYear() - 1,
        items: [{ item: unmatchedAwardItem({ title: 'Award book', authors: ['Award Author'], result: 'winner' }), matched: false }],
        refreshedAt: now,
      },
    ]);
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt: now,
      sections: [{ id: 'for-you', kind: 'for_you', title: 'For you', items: saved.books.map((book, i) => rawItem(saved, book, i)) }],
    });
    const { offered } = await service.browse(user, browseQuery);
    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: offered.sources }));

    const result = await service.browse(user, browseQuery);
    expect(result).toMatchObject({ headerCount: 0, pinned: [], headers: [] });
    expect(result).not.toHaveProperty('rateNext');
  });

  it('pins saved personal and highly recommended rows, hiding dismissed works and using full source counts', async () => {
    const { service, settings, saved, lists, guardian, store, forItems, awards } = setup(12);
    guardian.enabled = true;
    const now = new Date();
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2025:fantasy' },
      { ...saved, source: 'guardian', listId: 'guardian:raw', title: 'Guardian: a December round-up', publishedAt: now.toISOString() },
    ]);
    const winner = { title: 'Award book', authors: ['Award Author'], result: 'winner' as const };
    awards.current.mockResolvedValue([
      { awardId: 'hugo', year: now.getUTCFullYear() - 1, items: [{ item: unmatchedAwardItem(winner), matched: false }], refreshedAt: now },
    ]);
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt: now,
      sections: [{ id: 'for-you', kind: 'for_you', title: 'For you', items: saved.books.map((book, i) => rawItem(saved, book, i)) }],
    });
    store.dismissals.mockResolvedValue([saved.books[1]]);
    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: ['npr', 'goodreads'] }));

    const result = await service.browse(user, browseQuery);
    expect(result.pinned.map(({ id, source, total, items }) => [id, source, total, items.length])).toEqual([
      ['highly_recommended', 'top_picks', 11, 8],
      ['for-you', 'for_you', 11, 8],
    ]);
    expect(result.pinned[0].items.find(({ title }) => title === 'Book 1')).toMatchObject({
      read: true,
      sources: expect.arrayContaining(['NPR 2025']),
    });
    expect(result.pinned.flatMap(({ items }) => items)).not.toContainEqual(expect.objectContaining({ title: 'Book 2' }));
    expect(result.headers.map(({ id }) => id)).toEqual(['guardian:latest', `guardian:${now.getUTCFullYear()}`, 'award:hugo']);
    expect(result.offered.awards).toEqual(['hugo']);
    expect(result.rateNext).toHaveLength(1);
    expect(forItems).toHaveBeenCalledOnce();
    expect(forItems.mock.calls[0][0]).toHaveLength(33);

    const searched = await service.browse(user, { ...browseQuery, q: 'Book 11' });
    expect(searched).toMatchObject({ pinned: [{ total: 1 }, { total: 1 }] });
    expect(searched).not.toHaveProperty('rateNext');
    guardian.enabled = false;
    const disabled = await service.browse(user, browseQuery);
    expect(disabled.offered.sources).not.toContain('guardian');
    expect(disabled.headers.map(({ id }) => id)).toEqual(['award:hugo']);
  });

  it('keeps every award winner and nominee after a dismissal, while list headers hide the dismissed work', async () => {
    const { service, saved, store, awards } = setup(3);
    const now = new Date();
    const winner = { title: 'Award book', authors: ['Award Author'], result: 'winner' as const };
    const nominee = { title: 'Award nominee', authors: ['Award Author'], result: 'nominee' as const };
    awards.current.mockResolvedValue([
      {
        awardId: 'hugo',
        year: now.getUTCFullYear() - 1,
        items: [winner, nominee].map((book) => ({ item: unmatchedAwardItem(book), matched: false })),
        refreshedAt: now,
      },
    ]);
    store.dismissals.mockResolvedValue([{ title: nominee.title, authors: nominee.authors }, saved.books[1]]);

    const result = await service.browse(user, browseQuery);
    const header = (id: string) => result.headers.find((row) => row.id === id);
    expect(header('award:hugo')).toMatchObject({ total: 2 });
    expect(header('award:hugo')?.items.map(({ title }) => title)).toEqual(['Award book', 'Award nominee']);
    expect(header('npr:2025:sff')).toMatchObject({ total: 2 });
    expect(header('npr:2025:sff')?.items.map(({ title }) => title)).not.toContain('Book 2');
  });

  it('sends what each header is from: personal sources and lane, award about, nothing extra on lists', async () => {
    const { service, saved, store, awards } = setup(12);
    const now = new Date();
    awards.current.mockResolvedValue([
      {
        awardId: 'nebula',
        year: now.getUTCFullYear() - 1,
        items: [{ item: unmatchedAwardItem({ title: 'Award book', authors: ['Award Author'], result: 'winner' }), matched: false }],
        refreshedAt: now,
      },
    ]);
    const items = saved.books.map((book, i) => ({ ...rawItem(saved, book, i), voteSources: ['audible' as const, 'goodreads' as const] }));
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt: now,
      sections: [{ id: 'genre:fantasy', kind: 'genre', lane: 'fantasy', title: 'Fantasy', items }],
    });

    const result = await service.browse(user, browseQuery);
    expect(result.pinned.find(({ id }) => id === 'genre:fantasy')).toMatchObject({ lane: 'fantasy', sources: ['audible', 'goodreads'] });
    expect(result.headers.find(({ id }) => id === 'award:nebula')).toMatchObject({
      about: 'Chosen by working science fiction and fantasy writers.',
    });
    const npr = result.headers.find(({ id }) => id === 'npr:2025:sff');
    expect(npr).not.toHaveProperty('about');
    expect(npr).not.toHaveProperty('lane');

    const page = await service.header(user, 'genre:fantasy', { page: 1 });
    expect(page.header).toMatchObject({ lane: 'fantasy', sources: ['audible', 'goodreads'] });
    expect((await service.header(user, 'award:nebula', { page: 1 })).header.about).toBe('Chosen by working science fiction and fantasy writers.');
  });

  it('filters restricted accounts before counting results and keeps visibility across the selected library', async () => {
    const { service } = setup();
    const viewer = { ...user, contentFilters: { ...user.contentFilters, excludeGenreIds: [1] } };
    const result = await service.browse(viewer, { ...browseQuery, library: 7 });
    expect(result.restricted).toBe(true);
    expect(result.headers[0]).toMatchObject({ total: 1, items: [{ title: 'Book 1', ebook: { ownedBookId: null } }] });
    expect(result.headers[0].items).toHaveLength(1);
  });

  it('scopes ownership to the saved or requested library and treats missing libraries as all libraries', async () => {
    const { service, settings, candidates } = setup();
    const owned = async (library?: number) => (await service.browse(user, { ...browseQuery, library })).headers[0].items[0].ebook.ownedBookId;
    expect(await owned()).toBe(11);
    expect(await owned(7)).toBeNull();
    expect(candidates.mock.lastCall?.[1]).toEqual([7]);
    expect(await owned(99)).toBe(11);

    settings.get.mockResolvedValue(normalizeSettings({ libraryId: 7 }));
    expect(await owned()).toBeNull();
    settings.get.mockResolvedValue(normalizeSettings({ libraryId: 99 }));
    expect(await owned()).toBe(11);
    expect((await service.browse(user, browseQuery)).settings.libraryId).toBeNull();
  });
});
