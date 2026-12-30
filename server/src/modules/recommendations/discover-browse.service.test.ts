import { EMPTY_CONTENT_FILTER_RULES, type DiscoverItem, type DiscoverItemSentiment } from '@bookorbit/types';
import { drizzle } from 'drizzle-orm/node-postgres';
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
import { MemoryDiscoverCache } from './discover-cache';
import { TodaysPickService } from './todays-pick';
import { RecommendationsService } from './discover.service';
import { LatestFeedService } from './latest/latest-feed.service';
import { ReaderStateService } from './reader-state/reader-state.service';
import { ReaderStateRepository } from './reader-state/reader-state.repository';
import { upstreamHash } from './reader-state/reader-work';
import { clubList } from './lists/book-clubs';
import { rawItem } from './lists/list-ranking';
import type { ComingSoonService } from './releases/coming-soon.service';
import type { StoredList } from './lists/list-store.repository';
import { TASTE_HIGHLY_ID } from './picking/taste-row-ids';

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

function setup(
  count = 38,
  daily?: TodaysPickService,
  comingSoon?: Pick<ComingSoonService, 'section'>,
  web?: ConstructorParameters<typeof DiscoverBrowseService>[7],
) {
  const saved = list(count);
  const settings = { get: vi.fn().mockResolvedValue(normalizeSettings(null)), save: vi.fn() };
  const lists = {
    bookClubLists: vi.fn().mockResolvedValue([]),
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
    markAllDue: vi.fn(),
    markDue: vi.fn(),
    requestBuild: vi.fn(),
    dismissals: vi.fn().mockResolvedValue([]),
    likes: vi.fn().mockResolvedValue([]),
    addLike: vi.fn(),
    removeLike: vi.fn(),
  } satisfies Pick<
    DiscoverStoreRepository,
    'getState' | 'markViewed' | 'markAllDue' | 'markDue' | 'requestBuild' | 'dismissals' | 'likes' | 'addLike' | 'removeLike'
  >;
  const awards = {
    current: vi.fn<AwardStoreRepository['current']>().mockResolvedValue([]),
    history: vi.fn<AwardStoreRepository['history']>().mockResolvedValue([]),
  };
  const catalog = { list: vi.fn<AwardCatalogService['list']>(), years: vi.fn<AwardCatalogService['years']>() };
  const learning = {
    rateNext: vi.fn<DiscoverLearningRepository['rateNext']>().mockResolvedValue([{ bookId: 12, title: 'Another book', authors: ['Author'] }]),
    exposures: vi.fn().mockResolvedValue(() => 1),
    visibleBookIds: vi.fn().mockResolvedValue(new Set()),
    knownWorks: vi.fn().mockResolvedValue({ ids: new Map([[11, true]]), titles: new Map() }),
    recordServed: vi.fn(),
    skipRate: vi.fn(),
    clearExposure: vi.fn(),
    opinionsChangedSince: vi.fn().mockResolvedValue(false),
  };
  const feel = { rankingEnabled: vi.fn(), setRankingEnabled: vi.fn(), profiles: vi.fn().mockResolvedValue(new Map()) };
  const upstream = vi.fn().mockResolvedValue({ rows: [] });
  const readerState = new ReaderStateRepository(drizzle({ client: { query: upstream } as never }));
  const discover = new RecommendationsService(
    store,
    { getConfig: () => Promise.resolve({ audible: { enabled: true } }) },
    ownership,
    awards,
    catalog,
    mentions,
    feel,
    readerState,
    learning,
    lists,
    undefined,
    daily,
    comingSoon,
  );
  const forItems = vi.fn((items: Pick<DiscoverItem, 'workKey' | 'title'>[]) =>
    Promise.resolve(
      new Map<string, DiscoverItemSentiment>(
        items.filter(({ title }) => title === 'Book 1').map(({ workKey }) => [workKey, { readersPositive: 85, critics: 'positive' as const }]),
      ),
    ),
  );
  const tastes = { find: vi.fn().mockResolvedValue(null) };
  const service = new DiscoverBrowseService(discover, settings, lists, mentions, guardian, libraries, { forItems }, web, undefined, tastes);
  return {
    service,
    discover,
    settings,
    saved,
    lists,
    mentions,
    guardian,
    store,
    candidates,
    forItems,
    tastes,
    awards,
    catalog,
    learning,
    feel,
    upstream,
    readerState,
    ownership,
  };
}

describe('DiscoverBrowseService', () => {
  const browseQuery = { page: 1, sort: 'newest', q: '' } as const;

  it('leaves out the rows of tastes the reader hid after the page was built, and shows the page when they cannot be read', async () => {
    const { service, saved, store, tastes } = setup(12);
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt: new Date(),
      sections: [
        { id: 'taste:quiet', kind: 'genre', title: 'Quiet', items: items.slice(0, 4) },
        { id: 'taste:loud', kind: 'genre', title: 'Loud', items: items.slice(4, 8) },
      ],
    });
    const taste = (hidden: boolean) => ({
      tastes: [
        { id: 'quiet', hidden },
        { id: 'loud', hidden: false },
      ],
    });
    const ids = async () => (await service.browse(user, browseQuery)).pinned.map(({ id }) => id).filter((id) => id.startsWith('taste:'));

    tastes.find.mockResolvedValue(taste(false));
    expect(await ids()).toEqual(['taste:quiet', 'taste:loud']);
    tastes.find.mockResolvedValue(taste(true));
    expect(await ids()).toEqual(['taste:loud']);
    expect(tastes.find).toHaveBeenLastCalledWith(user.id);
    await expect(service.header(user, 'taste:quiet', { page: 1 })).rejects.toThrow(NotFoundException);
    tastes.find.mockRejectedValue(new Error('down'));
    expect(await ids()).toEqual(['taste:quiet', 'taste:loud']);
  });

  it('moves the shared row for a saved taste build and keeps its filters, annotations and full page', async () => {
    const { service, settings, saved, lists, store, candidates } = setup(12);
    lists.browse.mockResolvedValue([
      ...Array.from({ length: 10 }, (_, i) => ({ ...saved, listId: `npr:${2025 - i}:sff`, year: 2025 - i })),
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2025:fantasy' },
      { ...saved, source: 'hardcover', listId: 'hardcover:2025' },
    ]);
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    const picked = { id: 'for_you', kind: 'for_you', title: 'Picked for you', items };
    const generatedAt = new Date();
    store.getState.mockResolvedValue({ state: 'ready', generatedAt, sections: [picked] });
    store.dismissals.mockResolvedValue([saved.books[1]]);
    settings.get.mockResolvedValue(normalizeSettings({ pageSize: 10, libraryId: 8 }));

    const fallback = await service.browse(user, browseQuery);
    const [shared, personal] = fallback.pinned;
    expect(shared.id).toBe('highly_recommended');
    expect(fallback).not.toHaveProperty('everyone');
    store.getState.mockResolvedValue({
      state: 'ready',
      generatedAt,
      sections: [picked, { id: TASTE_HIGHLY_ID, kind: 'genre', title: 'Highly recommended for you', items: items.slice(2, 3) }],
    });

    const taste = await service.browse(user, browseQuery);
    expect(taste).toEqual({
      ...fallback,
      pinned: [personal, expect.objectContaining({ id: TASTE_HIGHLY_ID })],
      everyone: shared,
    });
    expect(taste.everyone?.items).toContainEqual(
      expect.objectContaining({
        title: 'Book 1',
        ebook: expect.objectContaining({ ownedBookId: 11 }),
        read: true,
        sentiment: { readersPositive: 85, critics: 'positive' },
      }),
    );
    expect(candidates).toHaveBeenCalledWith(expect.any(Array), [8], expect.anything());
    expect(taste.everyone?.total).toBe(11);
    const later = await service.browse(user, { ...browseQuery, page: 2 });
    expect(later.page).toBe(2);
    expect(later).not.toHaveProperty('everyone');
    const searched = await service.browse(user, { ...browseQuery, q: 'Book 12' });
    expect(searched.everyone?.items.map(({ title }) => title)).toEqual(['Book 12']);
    const full = await service.header(user, shared.id, { page: 1 });
    expect(full.header.items).toHaveLength(11);
    expect(full.header.items.map(({ title }) => title)).not.toContain('Book 2');

    settings.get.mockResolvedValueOnce(normalizeSettings({ sourcesOff: ['for_you'] }));
    const hiddenPersonal = await service.browse(user, browseQuery);
    expect(hiddenPersonal.pinned).toEqual([]);
    expect(hiddenPersonal.everyone?.id).toBe(shared.id);
    settings.get.mockResolvedValueOnce(normalizeSettings({ sourcesOff: ['top_picks'] }));
    expect(await service.browse(user, browseQuery)).not.toHaveProperty('everyone');
  });

  it('serves the release date in For you and in the matching pinned Browse row', async () => {
    const source = list(1);
    const book = { ...source.books[0], title: 'New audiobook' };
    const item = { ...rawItem(source, book, 0), releaseDate: '2027-01-02' };
    const section = vi.fn<ComingSoonService['section']>().mockResolvedValue({
      id: 'coming_soon',
      kind: 'coming_soon',
      title: 'Coming soon',
      items: [item],
    });
    const { discover, service } = setup(3, undefined, { section });
    const response = await discover.get(user);
    const browse = await service.browse(user, browseQuery);
    const expected = { kind: 'coming_soon', items: [{ workKey: item.workKey, releaseDate: item.releaseDate }] };
    expect(response.sections.find(({ kind }) => kind === 'coming_soon')).toMatchObject(expected);
    expect(browse.pinned.find(({ kind }) => kind === 'coming_soon')).toMatchObject(expected);
    expect(browse.headers.some(({ kind }) => kind === 'coming_soon')).toBe(false);
  });

  it('filters upstream dismissals and author mutes from For you, browse and opened Latest cards', async () => {
    const { service, discover, store, saved, upstream, readerState, forItems } = setup(8);
    saved.books[1].authors = ['First author', 'Mútéd Author'];
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    const hash = upstreamHash(items[0]);
    const savedHash = upstreamHash(items[2]);
    upstream.mockImplementation(({ text }: { text: string }) =>
      Promise.resolve({
        rows: text.includes('discovery_dismissals')
          ? [
              { kind: 'hidden', key: hash },
              { kind: 'author', key: 'muted author' },
            ]
          : text.includes('discovery_saved')
            ? [{ workKey: null, hash: savedHash }]
            : [],
      }),
    );
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'for_you', kind: 'for_you', title: 'For you', items }],
    });
    const [forYou] = (await discover.get(user)).sections;
    expect(forYou.items.map(({ title }) => title)).toEqual(items.slice(2).map(({ title }) => title));
    expect(forYou.items[0].saved).toBe(true);
    expect(forYou.items[1]).not.toHaveProperty('saved');
    const [pinned] = (await service.browse(user, browseQuery)).pinned;
    expect(pinned.items.map(({ title }) => title)).toEqual(items.slice(2).map(({ title }) => title));
    expect(pinned.items[0].saved).toBe(true);

    const latestState = {
      state: vi.fn(),
      saveState: vi.fn(),
      opens: vi.fn().mockResolvedValue(new Map()),
      markOpened: vi.fn(),
      see: vi.fn().mockResolvedValue(new Map()),
    };
    const latest = new LatestFeedService(service, discover, { forItems }, latestState, readerState);
    upstream.mockClear();
    const card = await latest.card(user, `list:${saved.listId}`, 1);
    expect(card.rest.map(({ title }) => title)).toEqual(items.slice(2).map(({ title }) => title));
    expect(card.card.total).toBe(6);
    expect(upstream.mock.calls.filter(([query]) => query.text.includes('discovery_dismissals'))).toHaveLength(1);
  });

  it('filters the club cards with the same reader rules and honors the source switch', async () => {
    const { service, discover, store, settings, lists, saved, upstream, readerState, forItems } = setup(4);
    const now = new Date('2026-12-26T12:00:00Z');
    saved.books[3].authors = ['Muted Author'];
    lists.bookClubLists.mockResolvedValue([
      {
        ...clubList('4170', '2026-12', 'Sword & Laser', 'https://example.com', saved.books),
        details: [],
        refreshedAt: now,
      },
    ]);
    store.dismissals.mockResolvedValue([saved.books[1]]);
    upstream.mockImplementation(({ text }: { text: string }) =>
      Promise.resolve({
        rows: text.includes('discovery_dismissals')
          ? [
              { kind: 'hidden', key: upstreamHash(saved.books[2]) },
              { kind: 'author', key: 'muted author' },
            ]
          : [],
      }),
    );
    const latest = new LatestFeedService(
      service,
      discover,
      { forItems },
      {
        state: vi.fn(),
        saveState: vi.fn(),
        opens: vi.fn().mockResolvedValue(new Map()),
        markOpened: vi.fn(),
        see: vi.fn().mockResolvedValue(new Map()),
      },
      readerState,
    );
    const id = 'list:book_clubs:2026-12';
    const result = await latest.card(user, id, 1, now);
    expect(result.card.total).toBe(1);
    expect(result.rest).toMatchObject([{ title: 'Book 1', ebook: { ownedBookId: 11 }, reason: { listTitle: 'Sword & Laser pick' } }]);
    const restricted = { ...user, contentFilters: { ...user.contentFilters, excludeGenreIds: [1] } };
    expect((await latest.card(restricted, id, 1, now)).rest.map(({ title }) => title)).toEqual(['Book 1']);
    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: ['book_clubs'] }));
    expect((await latest.latest(user, now)).cards.some((card) => card.id === id)).toBe(false);
    expect(lists.bookClubLists).toHaveBeenCalledTimes(2);
  });

  it('opens, saves and deletes catalogue cards with their canonical IDs', async () => {
    const { service, discover, forItems, readerState, ownership, saved, lists, guardian, catalog } = setup(4);
    guardian.enabled = true;
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, source: 'guardian', listId: 'guardian:issue', year: null, publishedAt: '2025-04-12T00:00:00Z' },
    ]);
    const awardItem = {
      ...rawItem(saved, saved.books[0], 0),
      reason: { kind: 'award' as const, result: 'winner' as const },
      awards: [],
      ebook: { ownedBookId: null, requestId: null, requestStatus: null },
      audiobook: { ownedBookId: null, requestId: null, requestStatus: null },
    };
    catalog.years.mockResolvedValue({ years: [{ year: 2024, items: [awardItem] }] });
    type Snapshot = Parameters<ReaderStateRepository['saveList']>[1];
    const retained = new Map<string, Snapshot>();
    vi.spyOn(readerState, 'savedPage').mockResolvedValue({ books: [], page: 1, pageCount: 1 });
    vi.spyOn(readerState, 'saveList').mockImplementation((_userId, snapshot) => {
      retained.set(snapshot.card.id, snapshot);
      return Promise.resolve();
    });
    vi.spyOn(readerState, 'savedList').mockImplementation((_userId, id) => Promise.resolve(retained.get(id)));
    vi.spyOn(readerState, 'savedCardIds').mockImplementation((_userId, ids) => Promise.resolve(new Set(ids.filter((id) => retained.has(id)))));
    vi.spyOn(readerState, 'savedLists').mockImplementation((_userId, after) =>
      Promise.resolve(
        after ? [] : [...retained.values()].map((snapshot) => ({ cardId: snapshot.card.id, snapshot, savedAt: new Date(), savedAtCursor: '' })),
      ),
    );
    vi.spyOn(readerState, 'removeList').mockImplementation((_userId, id) => {
      retained.delete(id);
      return Promise.resolve();
    });
    const latest = new LatestFeedService(
      service,
      discover,
      { forItems },
      {
        state: vi.fn().mockResolvedValue(undefined),
        saveState: vi.fn(),
        opens: vi.fn().mockResolvedValue(new Map()),
        markOpened: vi.fn(),
        see: vi.fn().mockResolvedValue(new Map()),
      },
      readerState,
    );
    const reader = new ReaderStateService(readerState, discover, ownership, latest, service);
    const awardId = 'award:hugo:2024';
    const guardianId = 'list:guardian:2025';
    const currentId = `list:${saved.listId}`;
    await expect(latest.card(user, awardId, 1)).resolves.toMatchObject({ card: { id: awardId, total: 1, group: 'awards' } });
    await expect(latest.card(user, guardianId, 1)).resolves.toMatchObject({ card: { id: guardianId, total: 4, group: 'critics' } });
    for (const id of [awardId, guardianId, currentId]) await reader.saveList(user, id);
    await expect(reader.saveList(user, 'list:npr:1900:sff')).rejects.toThrow('Unknown Latest card');
    const legacy = await reader.saved(user, 1);
    expect(legacy.savableLists).toEqual(['award', 'list']);
    expect(legacy.lists.every((card) => !('books' in card))).toBe(true);
    const expanded = await reader.saved(user, 1, true);
    expect(expanded.lists.map(({ id, group, books }) => [id, group, books?.length])).toEqual([
      [awardId, 'awards', 1],
      [guardianId, 'critics', 4],
      [currentId, 'critics', 4],
    ]);
    const { settings } = await service.latestRows(user, new Date());
    for (const hidden of [
      { ...settings, awardsOff: ['hugo' as const] },
      { ...settings, sourcesOff: ['awards' as const] },
    ]) {
      vi.spyOn(service, 'librarySettings').mockResolvedValueOnce({ settings: hidden, libraryId: null });
      await expect(latest.card(user, awardId, 1)).rejects.toThrow('Unknown Latest card');
      vi.spyOn(service, 'librarySettings').mockResolvedValueOnce({ settings: hidden, libraryId: null });
      await expect(reader.saveList(user, awardId)).rejects.toThrow('Unknown Latest card');
    }
    await reader.removeList(user, awardId);
    await reader.removeList(user, guardianId);
    expect((await reader.saved(user, 1)).lists.map(({ id }) => id)).toEqual([currentId]);
  });

  it('keeps a saved book on a later merged page after it enters the library', async () => {
    const { service, discover, forItems, readerState, ownership, upstream } = setup();
    const latest = new LatestFeedService(
      service,
      discover,
      { forItems },
      {
        state: vi.fn(),
        saveState: vi.fn(),
        opens: vi.fn(),
        markOpened: vi.fn(),
        see: vi.fn(),
      },
      readerState,
    );
    const saved = new ReaderStateService(readerState, discover, ownership, latest, service);
    const row = {
      title: 'Book 1',
      authors: ['Author'],
      workKey: 'b'.repeat(64),
      at: '2026-12-26T12:00:00Z',
      coverUrl: null,
      seriesIndex: null,
      seriesName: null,
      audibleId: null,
    };
    upstream.mockResolvedValueOnce({ rows: [{ page: 2, pageCount: 3, books: [row] }] });
    await expect(saved.saved(user, 2)).resolves.toMatchObject({
      page: 2,
      pageCount: 3,
      lists: [],
      books: [
        {
          title: row.title,
          workKey: row.workKey,
          savedAt: '2026-12-26T12:00:00.000Z',
          saved: true,
          ebook: { ownedBookId: 11, requestId: null, requestStatus: null },
          audiobook: { ownedBookId: null },
        },
      ],
    });
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('returns the daily pick only on browse page one, with one mood batch and no duplicate cards', async () => {
    const { service, store, saved, lists, feel, learning } = setup(12, new TodaysPickService(new MemoryDiscoverCache()));
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    lists.browse.mockResolvedValue(Array.from({ length: 22 }, (_, i) => ({ ...saved, listId: `npr:${2025 - i}:sff`, year: 2025 - i })));
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'more_like:seed', kind: 'more_like', title: 'More like Seed', seed: { title: 'Seed' }, items }],
    });
    feel.profiles.mockResolvedValue(new Map([[items[0].workKey, { version: 1, themes: [], axes: { pace: { value: 0.9, confidence: 1 } } }]]));
    const first = await service.browse(user, browseQuery);
    expect(first.today).toMatchObject({ sectionId: 'more_like:seed', item: { workKey: items[0].workKey, moods: ['quick'] } });
    expect(first.pinned[0]).toMatchObject({ kind: 'more_like', seed: { title: 'Seed' } });
    expect(first.pinned[0].items.map(({ workKey }) => workKey)).toContain(items[0].workKey);
    expect(feel.profiles).toHaveBeenCalledOnce();
    expect(learning.recordServed.mock.calls[0][1][0].items[0].workKey).toBe(items[0].workKey);
    expect((await service.browse(user, { ...browseQuery, page: 2 })).today).toBeUndefined();
  });

  it('keeps series continuations out of other personal, list and Highly recommended rows', async () => {
    const { service, store, saved, lists, guardian } = setup(6);
    guardian.enabled = true;
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2025:fantasy' },
      { ...saved, source: 'guardian', listId: 'guardian:roundup', publishedAt: new Date().toISOString() },
    ]);
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    const continuation = items[1];
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [
        { id: 'for_you', kind: 'for_you', title: 'For you', items },
        { id: 'series', kind: 'series', title: 'Finish a series you started', items: [continuation] },
      ],
    });
    const response = await service.browse(user, browseQuery);
    expect(
      [...response.pinned, ...response.headers]
        .filter(({ items }) => items.some(({ workKey }) => workKey === continuation.workKey))
        .map(({ kind }) => kind),
    ).toEqual(['series']);
  });

  it('keeps the NPR continuation when the For you source is disabled', async () => {
    const { service, store, settings, saved } = setup(4);
    const sequel = rawItem(saved, saved.books[1], 1);
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'series', kind: 'series', title: 'Series', items: [sequel] }],
    });
    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: ['for_you'] }));

    const response = await service.browse(user, browseQuery);
    expect(response.pinned).toEqual([]);
    expect(response.headers[0].items).toEqual(expect.arrayContaining([expect.objectContaining({ workKey: sequel.workKey })]));
    expect((await service.header(user, saved.listId, { page: 1 })).header.total).toBe(4);
  });

  it('returns a newly owned continuation to NPR and keeps catalog totals equal to Show all after dismissals', async () => {
    const { service, store, saved, candidates } = setup(4);
    const sequel = rawItem(saved, saved.books[0], 0);
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'series', kind: 'series', title: 'Series', items: [sequel] }],
    });
    store.dismissals.mockResolvedValue([saved.books[1]]);
    candidates.mockResolvedValue([]);
    const [catalog] = (await service.listCatalog(user)).lists;
    const [year] = catalog.years;
    const showAll = await service.header(user, year.headerId, { page: 1 });
    expect(year.total).toBe(2);
    expect(showAll.header.total).toBe(year.total);
    expect(showAll.header.items.map(({ title }) => title)).toEqual(['Book 3', 'Book 4']);

    candidates.mockResolvedValue([
      { bookId: 11, title: 'Book 1', subtitle: null, authors: ['Author'], isbn13: null, audibleId: null, formats: ['epub'] },
    ]);
    const response = await service.browse(user, browseQuery);
    expect(response.pinned).toEqual([]);
    expect(response.headers[0].items.map(({ title }) => title)).toEqual(['Book 1', 'Book 3', 'Book 4']);
    expect((await service.listCatalog(user)).lists[0].years[0].total).toBe(3);
  });

  it('opens distinct same-year NPR categories and Goodreads Fantasy through their catalog keys', async () => {
    const { service, saved, lists } = setup(2);
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, listId: 'npr:2025:nonfiction' },
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2025:fantasy' },
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2024:fantasy', year: 2024 },
    ]);
    const catalog = (await service.listCatalog(user)).lists;
    expect(catalog).toMatchObject([
      { key: 'npr:nonfiction', id: 'npr', title: 'NPR Books We Love: Nonfiction', years: [{ year: 2025 }] },
      { key: 'npr:sff', id: 'npr', title: 'NPR Books We Love: Sci-fi & fantasy', years: [{ year: 2025 }] },
      { key: 'goodreads_choice:fantasy', id: 'goodreads_choice', title: 'Goodreads Choice: Fantasy', years: [{ year: 2025 }, { year: 2024 }] },
    ]);
    for (const { key, id, years } of catalog) {
      for (const { year, headerId } of years) {
        const { header } = await service.header(user, headerId, { page: 1 });
        expect(header.items[0].signals).toMatchObject([{ kind: 'list', link: { kind: 'list', list: id, key, year } }]);
      }
    }
  });

  it('keeps today in its shelves on browse page one and in personal Show all totals', async () => {
    const { service, store, saved, awards } = setup(6, new TodaysPickService(new MemoryDiscoverCache()));
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    const today = items[1];
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'series', kind: 'series', title: 'Series', items: [today] }],
    });
    awards.current.mockResolvedValue([
      { awardId: 'hugo', year: new Date().getUTCFullYear() - 1, items: [{ item: today, matched: true }], refreshedAt: new Date() },
    ]);
    const first = await service.browse(user, browseQuery);
    expect(first.today?.item.workKey).toBe(today.workKey);
    expect(first.pinned.map(({ id, items }) => [id, items.map(({ workKey }) => workKey)])).toEqual([['series', [today.workKey]]]);
    expect(await service.header(user, 'series', { page: 1 })).toMatchObject({ header: { total: 1 }, pageCount: 1 });

    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'for-you', kind: 'for_you', title: 'For you', items }],
    });
    const refreshed = await service.browse(user, browseQuery);
    expect(refreshed.headers.map(({ id }) => id)).toContain('award:hugo');
    expect((await service.header(user, 'award:hugo', { page: 1 })).header.total).toBe(1);
    const all = await service.header(user, 'for-you', { page: 1 });
    expect(all.header.total).toBe(items.length);
    expect(all.header.items.map(({ workKey }) => workKey)).toContain(today.workKey);
    expect(all.header.items).toHaveLength(all.header.total);
  });

  it('keeps a dark comedy out of a saved Something lighter row and its Show all page', async () => {
    const { service, store, saved, feel } = setup(5);
    const items = saved.books.map((book, i) => rawItem(saved, book, i));
    store.getState.mockResolvedValue({
      generatedAt: new Date(),
      state: 'ready',
      sections: [{ id: 'lighter', kind: 'lighter', title: 'Something lighter', items }],
    });
    feel.profiles.mockResolvedValue(
      new Map([
        [
          items[0].workKey,
          {
            version: 1,
            themes: [],
            axes: {
              tone: { value: 0.1, confidence: 1 },
              violence: { value: 0.1, confidence: 1 },
              humour: { value: 0.9, confidence: 1 },
            },
          },
        ],
      ]),
    );
    const { pinned } = await service.browse(user, browseQuery);
    expect(pinned[0].items.map(({ workKey }) => workKey)).not.toContain(items[0].workKey);
    const { header } = await service.header(user, 'lighter', { page: 1 });
    expect(header.items.map(({ workKey }) => workKey)).not.toContain(items[0].workKey);
    expect(header.total).toBe(4);
  });

  it('shows Collider lists among the critics only while they are on, by the day they came out', async () => {
    const article = (id: string, publishedAt: string): StoredList => ({
      ...list(5),
      listId: `web:${id}`,
      source: 'web',
      title: `Collider: ${id}`,
      year: null,
      publishedAt,
      url: `https://collider.com/${id}/`,
    });
    const colliderLists = vi.fn().mockResolvedValue([article('older', '2026-03-01T00:00:00Z'), article('newer', '2026-04-01T00:00:00Z')]);
    const { service, settings } = setup(5, undefined, undefined, { shownLists: vi.fn().mockResolvedValue([]), colliderLists });
    // Older apps do not ask for it, and get pages without rows they would drop.
    expect((await service.browse(user, browseQuery)).headers.some(({ source }) => source === 'collider')).toBe(false);
    const asking = { ...browseQuery, collider: '1' as const };
    const first = await service.browse(user, asking);
    expect(first.offered.sources).toContain('collider');
    const shown = first.headers.filter(({ source }) => source === 'collider');
    expect(shown).toMatchObject([
      { id: 'web:newer', kind: 'list', year: 2026, sourceUrl: 'https://collider.com/newer/', total: 5 },
      { id: 'web:older' },
    ]);
    expect(shown[0]).not.toHaveProperty('publishedAt');
    expect(shown[0]).not.toHaveProperty('stored');
    expect((await service.header(user, 'web:older', { page: 1 })).header.title).toBe('Collider: older');

    const rows = await service.latestRows(user, new Date());
    expect(await service.catalogueRow(user, 'list:web:older', new Date(), rows)).toMatchObject({
      source: 'collider',
      title: 'Collider: older',
      stored: { listId: 'web:older' },
    });
    expect(await service.catalogueRow(user, 'list:web:other', new Date(), rows)).toBeUndefined();

    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: ['collider'] }));
    expect((await service.browse(user, asking)).headers.some(({ source }) => source === 'collider')).toBe(false);

    const off = setup(5, undefined, undefined, { shownLists: vi.fn().mockResolvedValue([]), colliderLists: vi.fn().mockResolvedValue([]) });
    expect((await off.service.browse(user, asking)).offered.sources).not.toContain('collider');
  });

  it('lists enabled sources and their existing headers newest first, with dismissed works removed and no build scheduled', async () => {
    const { service, saved, store, settings, lists, guardian } = setup(4);
    guardian.enabled = true;
    lists.browse.mockResolvedValue([
      { ...saved, listId: 'npr:2024:sff', year: 2024 },
      saved,
      { ...saved, source: 'guardian', listId: 'guardian:issue', year: null, publishedAt: '2025-04-12T00:00:00Z' },
      { ...saved, source: 'goodreads_choice', listId: 'goodreads-choice:2025:fantasy' },
      { ...saved, source: 'hardcover', listId: 'hardcover:trending', title: 'Hardcover: trending this month', year: null },
    ]);
    settings.get.mockResolvedValue(normalizeSettings({ sourcesOff: ['goodreads'] }));
    const dismissed = rawItem(saved, saved.books[0], 0);
    store.dismissals.mockResolvedValue([dismissed]);

    const result = await service.listCatalog(user);
    expect(result.lists).toMatchObject([
      {
        id: 'npr',
        title: 'NPR Books We Love: Sci-fi & fantasy',
        key: 'npr:sff',
        years: [
          { year: 2025, headerId: 'npr:2025:sff', total: 3 },
          { year: 2024, headerId: 'npr:2024:sff', total: 3 },
        ],
      },
      { id: 'guardian', key: 'guardian', title: 'Guardian SFF', years: [{ year: 2025, headerId: 'guardian:2025', total: 3 }] },
      {
        id: 'hardcover',
        key: 'hardcover:trending',
        title: 'Hardcover: trending this month',
        years: [{ year: null, headerId: 'hardcover:trending', total: 3 }],
      },
    ]);
    expect(result.lists.every(({ about }) => about.length > 0)).toBe(true);
    expect(store.markViewed).not.toHaveBeenCalled();
    expect(store.requestBuild).not.toHaveBeenCalled();
    expect(store.dismissals).toHaveBeenCalledWith(user.id);
    const guardianYear = result.lists.find(({ id }) => id === 'guardian')!.years[0];
    expect((await service.header(user, guardianYear.headerId, { page: 1 })).header.total).toBe(guardianYear.total);
  });

  it('caps browse rows and annotates sentiment once for the items returned', async () => {
    const { service, forItems, lists } = setup();
    const result = await service.browse(user, browseQuery);
    expect(result.headers[0]).toMatchObject({ id: 'npr:2025:sff', source: 'npr', total: 38 });
    expect(result.headers[0].items).toHaveLength(8);
    expect(result.headers[0].items[0].signals).toMatchObject([{ kind: 'list', link: { kind: 'list', list: 'npr', year: 2025 } }]);
    expect(result.offered).toEqual({ sources: ['for_you', 'top_picks', 'npr', 'goodreads', 'book_clubs'], awards: [] });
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

  it('offers Hardcover, with a header for its trending list, once that is stored', async () => {
    const { service, lists, saved } = setup(12);
    lists.browse.mockResolvedValue([
      saved,
      { ...saved, source: 'hardcover', listId: 'hardcover:trending', title: 'Hardcover: trending this month', year: null, lane: null },
    ]);
    const result = await service.browse(user, browseQuery);
    expect(result.offered.sources).toEqual(['for_you', 'top_picks', 'npr', 'goodreads', 'hardcover', 'book_clubs']);
    expect(result.headers.filter(({ source }) => source === 'hardcover').map(({ id }) => id)).toEqual(['hardcover:trending']);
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

  it('records later Show all pages as offered without recording them as head impressions', async () => {
    const { service, learning } = setup(54);
    await service.header(user, 'npr:2025:sff', { page: 2, q: '' });
    expect(learning.recordServed).toHaveBeenCalledExactlyOnceWith(user.id, expect.any(Array), expect.any(Date), false);
  });

  it('serves earlier award years beside the lists of their year only when asked, and opens one of them', async () => {
    const { service, awards } = setup();
    const winner = { title: 'Winner', authors: ['Author B'], result: 'winner' as const };
    const nominee = { title: 'Nominee', authors: ['Author A'], result: 'nominee' as const };
    awards.current.mockResolvedValue([
      { awardId: 'hugo', year: 2026, items: [{ item: unmatchedAwardItem(winner), matched: false }], refreshedAt: new Date() },
    ]);
    const past = { books: [nominee, winner], details: [null, null] };
    awards.history.mockResolvedValue([
      { awardId: 'hugo', year: 2026, ...past },
      { awardId: 'hugo', year: 2025, ...past },
      { awardId: 'nebula', year: 2025, ...past },
      { awardId: 'rita', year: 2018, ...past },
    ]);
    expect((await service.browse(user, browseQuery)).headers.map(({ id }) => id)).toEqual(['award:hugo', 'npr:2025:sff']);
    expect(awards.history).not.toHaveBeenCalled();

    const byYear = { ...browseQuery, byYear: '1' } as const;
    const result = await service.browse(user, byYear);
    expect(result.headers.map(({ id }) => id)).toEqual(['award:hugo', 'npr:2025:sff', 'award:hugo:2025', 'award:nebula:2025', 'award:rita:2018']);
    expect(result.offered.awards).toEqual(['hugo', 'nebula', 'rita']);
    expect((await service.browse(user, { ...byYear, group: 'awards', award: 'rita' })).headers.map(({ id }) => id)).toEqual(['award:rita:2018']);
    expect(result.headers[2].items.map(({ title }) => title)).toEqual(['Winner', 'Nominee']);
    expect((await service.browse(user, { ...byYear, group: 'critics' })).headers.map(({ id }) => id)).toEqual(['npr:2025:sff']);
    expect((await service.header(user, 'award:hugo:2025', { page: 1 })).header).toMatchObject({ title: 'Hugo Award 2025', total: 2 });
    expect((await service.header(user, 'award:hugo:2026', { page: 1 })).header).toMatchObject({ title: 'Hugo Award 2026', total: 1 });
    expect(awards.history).toHaveBeenCalledOnce();
  });

  it('reads earlier award years again as soon as an award has a newer one', async () => {
    const { service, awards } = setup();
    const winner = { title: 'Winner', authors: ['Author B'], result: 'winner' as const };
    const current = (year: number) => [
      { awardId: 'hugo' as const, year, items: [{ item: unmatchedAwardItem(winner), matched: false }], refreshedAt: new Date() },
    ];
    const byYear = { ...browseQuery, byYear: '1', group: 'awards' } as const;
    awards.current.mockResolvedValue(current(2025));
    await service.browse(user, byYear);
    awards.current.mockResolvedValue(current(2026));
    awards.history.mockResolvedValue([{ awardId: 'hugo', year: 2025, books: [winner], details: [null] }]);
    expect((await service.browse(user, byYear)).headers.map(({ id }) => id)).toEqual(['award:hugo', 'award:hugo:2025']);
  });

  it('keeps the page when earlier award years cannot be read, and tries again next time', async () => {
    const { service, awards } = setup();
    awards.history.mockRejectedValueOnce(new Error('database'));
    const byYear = { ...browseQuery, byYear: '1' } as const;
    expect((await service.browse(user, byYear)).headers.map(({ id }) => id)).toEqual(['npr:2025:sff']);
    await service.browse(user, byYear);
    expect(awards.history).toHaveBeenCalledTimes(2);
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
    expect(result).not.toHaveProperty('everyone');
    const full = await service.browse(user, { ...browseQuery, fullPersonal: '1' });
    expect(full.pinned.find(({ id }) => id === 'highly_recommended')?.items).toHaveLength(11);
    expect(result.pinned[0].items.find(({ title }) => title === 'Book 1')).toMatchObject({
      read: true,
      sources: expect.arrayContaining(['NPR 2025']),
    });
    expect(result.pinned.flatMap(({ items }) => items)).not.toContainEqual(expect.objectContaining({ title: 'Book 2' }));
    expect(result.headers.map(({ id }) => id)).toEqual(['guardian:latest', `guardian:${now.getUTCFullYear()}`, 'award:hugo']);
    expect(result.offered.awards).toEqual(['hugo']);
    expect(result.rateNext).toHaveLength(1);
    expect(forItems.mock.calls[0][0]).toHaveLength(33);

    const searched = await service.browse(user, { ...browseQuery, q: 'Book 11' });
    expect(searched).toMatchObject({ pinned: [{ total: 1 }, { total: 1 }] });
    expect(searched).not.toHaveProperty('rateNext');
    guardian.enabled = false;
    const disabled = await service.browse(user, browseQuery);
    expect(disabled.offered.sources).not.toContain('guardian');
    expect(disabled.headers.map(({ id }) => id)).toEqual(['award:hugo']);
  });

  it('filters a reader’s dismissals from award previews, award headers, and list rows', async () => {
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
    expect(header('award:hugo')).toMatchObject({ total: 1 });
    expect(header('award:hugo')?.items.map(({ title }) => title)).toEqual(['Award book']);
    const page = await service.header(user, 'award:hugo', { page: 1, q: '' });
    expect(page.header.items.map(({ title }) => title)).toEqual(['Award book']);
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

    const expanded = await service.browse(user, { ...browseQuery, fullPersonal: '1' });
    expect(result.pinned.find(({ id }) => id === 'genre:fantasy')?.items).toHaveLength(8);
    expect(expanded.pinned.find(({ id }) => id === 'genre:fantasy')?.items).toHaveLength(12);
    expect(expanded.headers).toEqual(result.headers);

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
