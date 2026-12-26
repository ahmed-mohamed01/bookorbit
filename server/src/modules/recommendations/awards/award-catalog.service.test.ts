import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import type { DiscoverLearningRepository } from '../discover-learning.repository';
import type { DiscoverOwnershipService } from '../discover-ownership.service';
import { AWARD_ABOUT } from './award-about';
import { AwardCatalogService } from './award-catalog.service';
import { unmatchedAwardItem } from './award-matcher.service';
import { AwardMentionsService } from './award-mentions.service';
import type { AwardStoreRepository } from './award-store.repository';
import type { AwardCatalogBook } from './award-year';
import type { AwardId } from './award.config';

const user = { id: 42, contentFilters: EMPTY_CONTENT_FILTER_RULES } as RequestUser;
const winner: AwardCatalogBook = { title: 'The Winner', authors: ['An Author'], result: 'winner' };
const nominee: AwardCatalogBook = { title: 'A Nominee', authors: ['Another Author'], result: 'nominee' };
const isbnOnly: AwardCatalogBook = { ...nominee, title: 'ISBN Match', isbn13: '9780306406157' };
const ownershipState = { ownedBookId: 1, requestId: null, requestStatus: null };
const now = new Date('2026-12-12T12:00:00Z');
const hugo = (year: number, books: AwardCatalogBook[]) => ({ awardId: 'hugo' as const, year, books });

function setup(restricted = false) {
  const latest = [hugo(2026, [nominee, winner]), { awardId: 'clarke' as const, year: 2026, books: [winner] }];
  const history = [
    hugo(2025, [nominee]),
    hugo(2024, [isbnOnly]),
    hugo(2023, [winner]),
    hugo(2022, [winner]),
    hugo(2021, [winner]),
    hugo(2020, [winner]),
  ];
  const matches = (work: { title: string; isbn13?: string | null }) => work.title === winner.title || work.isbn13 === isbnOnly.isbn13;
  const store = {
    latestCatalog: vi
      .fn<AwardStoreRepository['latestCatalog']>()
      .mockImplementation((id?: AwardId) => Promise.resolve(latest.filter(({ awardId }) => !id || awardId === id))),
    historyCatalog: vi
      .fn<AwardStoreRepository['historyCatalog']>()
      .mockImplementation((_id, _include, from, limit) =>
        Promise.resolve(history.filter(({ year }) => from === undefined || year <= from).slice(0, limit ?? history.length)),
      ),
    find: vi.fn<AwardStoreRepository['find']>().mockResolvedValue({
      awardId: 'hugo',
      year: 2026,
      items: [{ item: { ...unmatchedAwardItem(winner), description: 'A saved description' }, matched: true }],
      refreshedAt: now,
    }),
    history: vi.fn<AwardStoreRepository['history']>().mockResolvedValue([]),
  };
  const ownership = {
    isRestricted: vi.fn<DiscoverOwnershipService['isRestricted']>().mockReturnValue(restricted),
    visibleWorks: vi.fn<DiscoverOwnershipService['visibleWorks']>().mockImplementation((items) => Promise.resolve(items.filter(matches))),
    annotate: vi
      .fn<DiscoverOwnershipService['annotate']>()
      .mockImplementation((items) =>
        Promise.resolve(
          items.filter((item) => !restricted || matches(item)).map((item) => ({ ...item, ebook: ownershipState, audiobook: ownershipState })),
        ),
      ),
  };
  const repository = store as unknown as AwardStoreRepository;
  const mentions = new AwardMentionsService(repository);
  return { catalog: new AwardCatalogService(repository, ownership as unknown as DiscoverOwnershipService, mentions), store, ownership };
}

describe('AwardCatalogService', () => {
  it('lists saved awards in Discover order with newest-first counts and no annotation', async () => {
    const { catalog, ownership, store } = setup();
    const { awards } = await catalog.list(user);
    expect(awards.map(({ id }) => id)).toEqual(['hugo', 'clarke']);
    expect(awards.map(({ about }) => about)).toEqual([AWARD_ABOUT.hugo, AWARD_ABOUT.clarke]);
    expect(awards[0].years.slice(0, 3)).toEqual([
      { year: 2026, winners: 1, nominees: 1 },
      { year: 2025, winners: 0, nominees: 1 },
      { year: 2024, winners: 0, nominees: 1 },
    ]);
    expect(ownership.visibleWorks).not.toHaveBeenCalled();
    expect(ownership.annotate).not.toHaveBeenCalled();
    expect(store.history).not.toHaveBeenCalled();
    expect(store.find).not.toHaveBeenCalled();
  });

  it('starts at or below a year, fetches details for the page, and handles a date before the first year', async () => {
    const { catalog, ownership, store } = setup();
    const latest = await catalog.years('hugo', undefined, 1, user);
    expect(latest.years[0].items.map(({ title }) => title)).toEqual([winner.title, nominee.title]);
    expect(latest.years[0].items[0]).toMatchObject({ description: 'A saved description', reason: { kind: 'award', result: 'winner' } });
    expect(latest.years[0].items[1]).toMatchObject({ description: null, coverUrl: null, reason: { kind: 'award', result: 'nominee' } });

    const older = await catalog.years('hugo', 2024, 2, user);
    expect(older.years.map(({ year }) => year)).toEqual([2024, 2023]);
    expect(older.years[0].items[0].awards).toContainEqual({
      awardId: 'hugo',
      title: 'Hugo Award',
      category: 'Best Novel',
      year: 2024,
      result: 'nominee',
    });
    expect(store.history).toHaveBeenCalledExactlyOnceWith('hugo', [2024, 2023]);
    expect(ownership.annotate.mock.calls[1][0].map(({ title }) => title)).toEqual([isbnOnly.title, winner.title]);
    await expect(catalog.years('hugo', 2019, 8, user)).resolves.toEqual({ years: [] });
    expect((await catalog.years('hugo', Number.MAX_SAFE_INTEGER, 8, user)).years).toHaveLength(7);
  });

  it('applies the same reader visibility to page counts, skips empty years and annotates only returned works', async () => {
    const { catalog, ownership, store } = setup(true);
    const { awards } = await catalog.list(user);
    const { years } = await catalog.years('hugo', 2026, 3, user);
    expect(years.map(({ year }) => year)).toEqual([2026, 2024, 2023]);
    expect(awards[0].years.slice(0, 3)).toEqual(
      years.map(({ year, items }) => ({
        year,
        winners: items.filter(({ reason }) => reason?.kind === 'award' && reason.result === 'winner').length,
        nominees: items.filter(({ reason }) => reason?.kind === 'award' && reason.result === 'nominee').length,
      })),
    );
    expect(years[1].items[0]).toMatchObject({ isbn13: isbnOnly.isbn13, ebook: { ownedBookId: 1 } });
    expect(ownership.annotate).toHaveBeenCalledOnce();
    expect(ownership.annotate.mock.calls[0][0].map(({ title }) => title)).toEqual([winner.title, isbnOnly.title]);
    expect(store.history).toHaveBeenCalledExactlyOnceWith('hugo', [2024, 2023]);
  });

  it('returns the surviving catalog and falls back to the listed books if enrichment cannot be read', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { catalog, store } = setup();
      store.latestCatalog.mockRejectedValue(new Error('Latest unavailable'));
      store.history.mockRejectedValue(new Error('Metadata unavailable'));
      expect((await catalog.list(user)).awards.map(({ id }) => id)).toEqual(['hugo']);
      const { years } = await catalog.years('hugo', undefined, 1, user);
      expect(years[0].items[0]).toMatchObject({ title: nominee.title, coverUrl: null, ebook: { ownedBookId: 1 }, awards: [{ awardId: 'hugo' }] });
      expect(warning).toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('marks the books the reader finished as read, by owned copy or by title and author', async () => {
    const { store, ownership } = setup();
    const known = {
      ids: new Map<number, boolean>(),
      titles: new Map([
        ['the winner', [{ title: 'the winner', authors: [winner.authors[0]], finished: true }]],
        ['a nominee', [{ title: 'a nominee', authors: [nominee.authors[0]], finished: false }]],
      ]),
    };
    const learning = { knownWorks: vi.fn<DiscoverLearningRepository['knownWorks']>().mockResolvedValue(known) };
    const repository = store as unknown as AwardStoreRepository;
    const catalog = new AwardCatalogService(
      repository,
      ownership as unknown as DiscoverOwnershipService,
      new AwardMentionsService(repository),
      learning as unknown as DiscoverLearningRepository,
    );

    const [{ items }] = (await catalog.years('hugo', undefined, 1, user)).years;
    expect(items.map(({ title, read }) => [title, read])).toEqual([
      [winner.title, true],
      [nominee.title, undefined],
    ]);
    expect(learning.knownWorks).toHaveBeenCalledExactlyOnceWith(user.id, [1], [winner.title, nominee.title]);

    known.titles.clear();
    known.ids.set(1, true);
    const byCopy = (await catalog.years('hugo', undefined, 1, user)).years[0].items;
    expect(byCopy.every(({ read }) => read)).toBe(true);

    learning.knownWorks.mockRejectedValue(new Error('Reading unavailable'));
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const unread = (await catalog.years('hugo', undefined, 1, user)).years[0].items;
      expect(unread.map(({ read }) => read)).toEqual([undefined, undefined]);
    } finally {
      warning.mockRestore();
    }
  });

  it.each([false, true])('fails the years request when ownership cannot be read (restricted: %s)', async (restricted) => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { catalog, ownership } = setup(restricted);
      ownership.annotate.mockRejectedValue(new Error('Ownership unavailable'));
      await expect(catalog.years('hugo', undefined, 1, user)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('source=ownership'));
    } finally {
      warning.mockRestore();
    }
  });
});
