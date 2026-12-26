import type { DiscoverSource } from '@bookorbit/types';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import type { AwardCatalogService } from './awards/award-catalog.service';
import { unmatchedAwardItem } from './awards/award-matcher.service';
import { indexAwardMentions, type AwardMentionsService } from './awards/award-mentions.service';
import type { AwardStoreRepository, StoredAward } from './awards/award-store.repository';
import type { AwardId } from './awards/award.config';
import type { DiscoverLearningRepository, LearnedEvent } from './discover-learning.repository';
import type { DiscoverOwnershipService } from './discover-ownership.service';
import type { DiscoverStoreRepository, DiscoverUserState } from './discover-store.repository';
import type { BrowseHeaderDraft } from './browse/browse-header';
import { RecommendationsService, VISIBILITY_TTL_MS } from './discover.service';
import type { ListStoreRepository, StoredList } from './lists/list-store.repository';
import type { PermissionService } from '../../common/services/permission.service';
import type { BuiltItem, BuiltSection } from './pipeline/pick-scoring';
import type { LikedWork } from './pipeline/liked-work';
import { workKey } from './pipeline/work-identity';

const user = { id: 42, contentFilters: EMPTY_CONTENT_FILTER_RULES } as RequestUser;
const item: BuiltItem = {
  title: 'The Pick: A Novel',
  authors: ['A. Writer'],
  workKey: workKey({ title: 'The Pick: A Novel', authors: ['A. Writer'] }),
  subtitle: null,
  seriesName: null,
  seriesIndex: null,
  coverUrl: null,
  year: null,
  description: null,
  audibleId: null,
  isbn13: null,
  language: null,
  reason: { kind: 'seeds', seedTitle: 'The Seed', otherSeedCount: 0 },
};
function pick(title: string, overrides: Partial<BuiltItem> = {}): BuiltItem {
  const work = { title, authors: [`Author of ${title}`] };
  return { ...item, ...work, workKey: workKey(work), ...overrides };
}
const others = ['One', 'Two', 'Three', 'Four'].map((title) => pick(title));
const section: BuiltSection = { id: 'for-you', kind: 'for_you', title: 'For you', items: [item, ...others] };

function award(awardId: AwardId, year = 2026, overrides: Partial<BuiltItem> = {}): StoredAward {
  const book = { title: `The ${awardId} winner`, authors: ['Award Author'], result: 'winner' as const };
  return { awardId, year, items: [{ item: { ...unmatchedAwardItem(book), ...overrides }, matched: true }], refreshedAt: new Date() };
}

const format = { ownedBookId: null, requestId: null, requestStatus: null };

function setup(overrides?: Partial<DiscoverUserState>) {
  const state: DiscoverUserState | null = overrides
    ? {
        userId: user.id,
        state: 'ready',
        generatedAt: new Date(),
        sections: [section],
        attemptedAt: null,
        dueAt: null,
        lastViewedAt: null,
        ...overrides,
      }
    : null;
  const liked = new Map<string, LikedWork>();
  const store = {
    getState: vi.fn<DiscoverStoreRepository['getState']>().mockResolvedValue(state),
    markViewed: vi.fn<DiscoverStoreRepository['markViewed']>().mockResolvedValue(undefined),
    markDue: vi.fn<DiscoverStoreRepository['markDue']>().mockResolvedValue(undefined),
    requestBuild: vi.fn<DiscoverStoreRepository['requestBuild']>().mockResolvedValue(undefined),
    dismissals: vi.fn<DiscoverStoreRepository['dismissals']>().mockResolvedValue([]),
    addDismissal: vi.fn<DiscoverStoreRepository['addDismissal']>().mockImplementation((_userId, work) => {
      store.dismissals.mockResolvedValue([work]);
      return Promise.resolve();
    }),
    removeDismissal: vi.fn<DiscoverStoreRepository['removeDismissal']>().mockImplementation(() => {
      store.dismissals.mockResolvedValue([]);
      return Promise.resolve();
    }),
    likes: vi.fn<DiscoverStoreRepository['likes']>().mockImplementation(() => Promise.resolve([...liked.values()])),
    addLike: vi.fn<DiscoverStoreRepository['addLike']>().mockImplementation((_userId, work) => {
      liked.set(work.workKey, { ...work, createdAt: new Date() });
      return Promise.resolve();
    }),
    removeLike: vi.fn<DiscoverStoreRepository['removeLike']>().mockImplementation((_userId, key) => {
      liked.delete(key);
      return Promise.resolve();
    }),
  };
  const config = { getConfig: vi.fn().mockResolvedValue({ audible: { enabled: true } }) };
  const ownership = {
    annotate: vi
      .fn<DiscoverOwnershipService['annotate']>()
      .mockImplementation((items) => Promise.resolve(items.map((pick) => ({ ...pick, ebook: format, audiobook: format })))),
    isRestricted: vi.fn<DiscoverOwnershipService['isRestricted']>().mockReturnValue(false),
    visibleWorks: vi.fn<DiscoverOwnershipService['visibleWorks']>().mockResolvedValue([]),
  };
  const awards = { current: vi.fn<AwardStoreRepository['current']>().mockResolvedValue([]) };
  const catalog = { list: vi.fn<AwardCatalogService['list']>(), years: vi.fn<AwardCatalogService['years']>() };
  const mentions = { lookup: vi.fn<AwardMentionsService['lookup']>().mockResolvedValue(indexAwardMentions([])) };
  return {
    service: new RecommendationsService(store, config, ownership, awards, catalog, mentions),
    state,
    store,
    config,
    ownership,
    awards,
    mentions,
  };
}

describe('RecommendationsService', () => {
  it('checks a restricted reader only for works not checked in the last few minutes', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-12T12:00:00Z') });
    try {
      const { service, ownership } = setup({});
      ownership.isRestricted.mockReturnValue(true);
      ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title !== 'Two')));
      const row = (items: BuiltItem[]) => ({ id: 'npr:2025:sff', source: 'npr', kind: 'list', title: 'NPR', year: 2025, items }) as BrowseHeaderDraft;
      const [first] = await service.browseVisible([row(others.slice(0, 2))], user);
      expect(first.items.map(({ title }) => title)).toEqual(['One']);
      const [second] = await service.browseVisible([row(others)], user);
      expect(second.items.map(({ title }) => title)).toEqual(['One', 'Three', 'Four']);
      expect(ownership.visibleWorks.mock.calls.map(([works]) => works.map(({ title }) => title))).toEqual([
        ['One', 'Two'],
        ['Three', 'Four'],
      ]);
      vi.advanceTimersByTime(VISIBILITY_TTL_MS);
      await service.browseVisible([row(others)], user);
      expect(ownership.visibleWorks).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the lists, most used first, on a row no reader votes filled', async () => {
    const listed = (title: string, listSources: DiscoverSource[]) =>
      pick(title, { reason: { kind: 'list', listTitle: 'A list', otherListCount: 0 }, listSources });
    const items = [listed('One', ['goodreads_choice']), ...Array.from({ length: 6 }, (_, i) => listed(`NPR ${i}`, ['npr', 'goodreads_choice']))];
    const { service } = setup({ sections: [{ ...section, kind: 'genre', items }] });
    const [row] = (await service.get(user)).sections;
    expect(row.sources).toEqual(['goodreads_choice', 'npr']);
    expect(row.items[0]).not.toHaveProperty('listSources');
  });

  it.each(['for_you', 'because_you_read', 'genre'] as const)('reports vote sources from the visible items in a %s row', async (kind) => {
    const sourced = pick('Readers’ pick', { voteSources: ['goodreads', 'audible'] });
    const plain = Array.from({ length: 6 }, (_, i) => pick(`Audible ${i}`));
    const { service, store } = setup({ sections: [{ ...section, kind, items: [sourced, ...plain] }] });
    const visible = await service.get(user);
    expect(visible.sections[0].sources).toEqual(['audible', 'goodreads']);
    expect(visible.sections[0].items[0]).not.toHaveProperty('voteSources');
    store.dismissals.mockResolvedValue([sourced]);
    expect((await service.get(user)).sections[0].sources).toEqual(['audible']);
  });

  it('adds newest and historical award mentions to personal picks, matching subtitles and pen names', async () => {
    const { service, mentions } = setup({});
    const winner = { title: 'The Pick', authors: ['A Pen Name', 'A. Writer'], result: 'winner' as const };
    mentions.lookup.mockResolvedValue(
      indexAwardMentions([
        { awardId: 'nebula', year: 2026, books: [{ ...winner, result: 'nominee' }] },
        { awardId: 'hugo', year: 2024, books: [winner] },
      ]),
    );
    const { sections } = await service.get(user);
    expect(sections[0].items[0].awards).toEqual([
      { awardId: 'hugo', title: 'Hugo Award', category: 'Best Novel', year: 2024, result: 'winner' },
      { awardId: 'nebula', title: 'Nebula Award', category: 'Best Novel', year: 2026, result: 'nominee' },
    ]);
    expect(sections[0].items[1].awards).toEqual([]);
  });
  it('records a first view before scheduling a build and returns immediately with building', async () => {
    const { service, store, ownership } = setup();
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', restricted: false, sections: [] });
    expect(store.markViewed).toHaveBeenCalledWith(user.id, expect.any(Date), true);
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, store.markViewed.mock.calls[0][1]);
    expect(store.markViewed).toHaveBeenCalledBefore(store.requestBuild);
    expect(ownership.annotate).not.toHaveBeenCalled();
  });

  it('returns building for a row created by a previous view with no completed build', async () => {
    const { service, store } = setup({ state: 'needs_seeds', generatedAt: null, sections: null });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', restricted: false, sections: [] });
    expect(store.requestBuild).toHaveBeenCalledOnce();
  });

  it('returns a completed needs_seeds result', async () => {
    const { service, state, store } = setup({ state: 'needs_seeds', sections: null });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: state!.generatedAt!.toISOString(),
      personal: 'needs_seeds',
      restricted: false,
      sections: [],
    });
    expect(store.requestBuild).not.toHaveBeenCalled();
  });

  it('schedules stale data for replacement and returns its last successful timestamp', async () => {
    const generatedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    const { service, store, ownership } = setup({ generatedAt });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: generatedAt.toISOString(),
      personal: 'building',
      restricted: false,
      sections: [],
    });
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, expect.any(Date));
    expect(ownership.annotate).not.toHaveBeenCalled();
  });

  it('reads Audible at request time and gives source_off priority without scheduling', async () => {
    const { service, state, store, config, ownership } = setup({});
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready' });
    config.getConfig.mockResolvedValue({ audible: { enabled: false } });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: state!.generatedAt!.toISOString(),
      personal: 'source_off',
      restricted: false,
      sections: [],
    });
    expect(store.markViewed).toHaveBeenCalledTimes(2);
    expect(store.markViewed).toHaveBeenLastCalledWith(user.id, expect.any(Date), false);
    expect(store.requestBuild).not.toHaveBeenCalled();
    expect(ownership.annotate).toHaveBeenCalledOnce();
    expect(state?.sections).toEqual([section]);
  });

  it('starts building on the first enabled visit after an initially disabled source', async () => {
    const { service, store, config } = setup();
    config.getConfig.mockResolvedValueOnce({ audible: { enabled: false } });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'source_off', restricted: false, sections: [] });
    expect(store.requestBuild).not.toHaveBeenCalled();
    store.getState.mockResolvedValue({
      userId: user.id,
      state: 'needs_seeds',
      generatedAt: null,
      sections: null,
      attemptedAt: null,
      dueAt: null,
      lastViewedAt: new Date(),
    });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', restricted: false, sections: [] });
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('starts building on re-enable when the last good build had no saved picks', async () => {
    const generatedAt = new Date();
    const { service, store } = setup({ state: 'source_off', generatedAt, sections: [] });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: generatedAt.toISOString(),
      personal: 'building',
      restricted: false,
      sections: [],
    });
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('shows fresh saved picks on re-enable and schedules a new build', async () => {
    const { service, store, state } = setup({ state: 'source_off' });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: state!.generatedAt!.toISOString(),
      personal: 'ready',
      restricted: false,
      sections: [
        { ...section, sources: ['audible'], items: section.items.map((pick) => ({ ...pick, ebook: format, audiobook: format, awards: [] })) },
      ],
    });
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('hides a dismissal without scheduling and asks for a build on undo', async () => {
    const { service, store, state } = setup({});
    const work = { title: 'The Pick', authors: ['A Writer'] };
    const key = workKey(work);
    expect(key).not.toBe(item.workKey);
    await expect(service.dismiss(user, work)).resolves.toEqual({ workKey: key });
    expect(store.addDismissal).toHaveBeenCalledWith(user.id, { ...work, workKey: key });
    expect(store.markDue).not.toHaveBeenCalled();
    const shown = async () => (await service.get(user)).sections.map(({ items }) => items.map(({ title }) => title));
    expect(await shown()).toEqual([others.map(({ title }) => title)]);
    store.getState.mockResolvedValue({ ...state!, generatedAt: new Date() });
    expect(await shown()).toEqual([others.map(({ title }) => title)]);
    store.requestBuild.mockClear();
    await service.undoDismissal(user, key);
    expect(store.removeDismissal).toHaveBeenCalledWith(user.id, key);
    // requestBuild, unlike markDue, keeps the wait after a failed build.
    expect(store.markDue).not.toHaveBeenCalled();
    expect(store.requestBuild).toHaveBeenCalledExactlyOnceWith(user.id, expect.any(Date));
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [{ items: [{ workKey: item.workKey }, {}, {}, {}, {}] }] });
  });

  it('marks a liked pick on the page, drops its dismissal, and asks for a build shortly', async () => {
    const { service, store } = setup({});
    const work = { title: item.title, authors: item.authors, audibleId: ' b08g9prs1k ' };
    await service.dismiss(user, work);
    store.requestBuild.mockClear();
    const before = Date.now();
    await expect(service.like(user, work)).resolves.toEqual({ workKey: item.workKey });
    expect(store.removeDismissal).toHaveBeenCalledWith(user.id, item.workKey);
    expect(store.addLike).toHaveBeenCalledWith(user.id, {
      workKey: item.workKey,
      title: item.title,
      authors: item.authors,
      seriesName: null,
      audibleId: 'B08G9PRS1K',
    });
    const [[, at]] = store.requestBuild.mock.calls;
    expect(at.getTime()).toBeGreaterThanOrEqual(before + 2 * 60_000);
    expect(store.markDue).not.toHaveBeenCalled();

    const [{ items }] = (await service.get(user)).sections;
    expect(items[0]).toMatchObject({ workKey: item.workKey, liked: true });
    expect(items.slice(1).some((shown) => 'liked' in shown)).toBe(false);

    store.requestBuild.mockClear();
    await service.undoLike(user, item.workKey);
    expect(store.removeLike).toHaveBeenCalledWith(user.id, item.workKey);
    expect(store.requestBuild).toHaveBeenCalledOnce();
    expect((await service.get(user)).sections[0].items[0]).not.toHaveProperty('liked');
  });

  it('matches a like sent with a shorter title by its author, as a dismissal does', async () => {
    const { service } = setup({});
    await service.like(user, { title: 'The Pick', authors: ['A. Writer'] });
    const [{ items }] = (await service.get(user)).sections;
    expect(items.map(({ liked }) => liked ?? false)).toEqual([true, false, false, false, false]);
  });

  it('drops a like when the same book is dismissed', async () => {
    const { service, store } = setup({});
    await service.like(user, item);
    await service.dismiss(user, item);
    expect(store.removeLike).toHaveBeenCalledWith(user.id, item.workKey);
    expect(store.removeLike).toHaveBeenCalledBefore(store.addDismissal);
    await expect(store.likes(user.id)).resolves.toEqual([]);
  });

  it('hides an author-less pick by its work key', async () => {
    const work = { title: item.title, authors: [] };
    const { service } = setup({
      sections: [{ ...section, items: [pick(item.title, work), ...others].map((pick) => ({ ...pick, workKey: workKey(pick) })) }],
    });
    await service.dismiss(user, work);
    const [{ items }] = (await service.get(user)).sections;
    expect(items.map(({ title }) => title)).toEqual(others.map(({ title }) => title));
  });

  it.each([
    ['before the rebuild', 'a'.repeat(32)],
    ['after the rebuild', workKey({ title: 'Saga (Volume 1)', authors: [] })],
  ])('honors an author-less dismissal saved under an earlier key, %s', async (_when, builtKey) => {
    const authorless = pick('Saga (Volume 1)', { authors: [], workKey: builtKey });
    const { service, store } = setup({ sections: [{ ...section, items: [authorless, ...others] }] });
    store.dismissals.mockResolvedValue([{ title: authorless.title, authors: [], workKey: 'a'.repeat(32) }]);
    const [{ items }] = (await service.get(user)).sections;
    expect(items.map(({ title }) => title)).toEqual(others.map(({ title }) => title));
  });

  it('hides a dismissed title that is entirely in brackets', async () => {
    const bracketed = pick('[Untitled]');
    const { service } = setup({ sections: [{ ...section, items: [bracketed, ...others] }] });
    await service.dismiss(user, bracketed);
    const [{ items }] = (await service.get(user)).sections;
    expect(items.map(({ title }) => title)).toEqual(others.map(({ title }) => title));
  });

  it('leaves out a personal row with too few picks left to show, and only that row', async () => {
    const because: BuiltSection = { id: 'because:x', kind: 'because_you_read', title: 'Because you read X', items: [item, ...others] };
    const { service, ownership } = setup({ sections: [{ ...section, items: section.items.slice(0, 4) }, because] });
    const ids = async () => (await service.get(user)).sections.map(({ id }) => id);
    expect(await ids()).toEqual(['for-you', 'because:x']);
    ownership.annotate.mockImplementationOnce((items) =>
      Promise.resolve(items.filter(({ title }) => title !== 'Three').map((pick) => ({ ...pick, ebook: format, audiobook: format }))),
    );
    expect(await ids()).toEqual([]);
    await service.dismiss(user, others[3]);
    expect(await ids()).toEqual(['for-you']);
  });

  it('does not name a book that a reader with content filters cannot see now', async () => {
    const seen = { title: 'Seen', authors: ['A. Writer'], audibleId: null };
    const hidden = { title: 'Hidden', authors: ['A. Writer'], audibleId: null };
    const from = (seed: typeof seen | undefined, row: BuiltSection): BuiltSection => ({
      ...row,
      items: row.items.map((pick) => {
        const reason = { kind: 'seeds' as const, seedTitle: seed?.title ?? 'Unknown', otherSeedCount: 0 };
        return { ...pick, seed, reason, signals: [reason, { kind: 'genre' as const, lane: 'fantasy' as const }] };
      }),
    });
    const because = (seed: typeof seen | undefined, id: string) => from(seed, { ...section, id, kind: 'because_you_read', title: id });
    const forYou = {
      ...section,
      items: [seen, hidden, undefined, seen].flatMap((seed, index) => from(seed, { ...section, items: [others[index]] }).items),
    };
    const { service, ownership } = setup({ sections: [forYou, because(seen, 'seen'), because(hidden, 'hidden'), because(undefined, 'unknown')] });

    const open = await service.get(user);
    expect(open).toMatchObject({ restricted: false, sections: [{ id: 'for-you' }, { id: 'seen' }, { id: 'hidden' }, { id: 'unknown' }] });
    expect(JSON.stringify(open)).not.toContain('"seed"');
    expect(ownership.visibleWorks).not.toHaveBeenCalled();

    ownership.isRestricted.mockReturnValue(true);
    ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title === 'Seen')));
    const filtered = await service.get(user);
    expect(filtered.restricted).toBe(true);
    expect(filtered.sections.map(({ id }) => id)).toEqual(['for-you', 'seen']);
    const reason = { kind: 'seeds', seedTitle: 'Seen', otherSeedCount: 0 };
    expect(filtered.sections[0].items.map((pick) => pick.reason)).toEqual([reason, null, null, reason]);
    const genre = { kind: 'genre', lane: 'fantasy' };
    expect(filtered.sections[0].items.map((pick) => pick.signals)).toEqual([[reason, genre], [genre], [genre], [reason, genre]]);
    expect(JSON.stringify(filtered)).not.toContain('Hidden');
    expect(ownership.visibleWorks).toHaveBeenCalledExactlyOnceWith([seen, hidden], user);
  });

  it('drops sections with no picks after ownership filtering and propagates ownership errors', async () => {
    const { service, ownership } = setup({});
    ownership.annotate.mockResolvedValueOnce([]);
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [] });
    const error = new Error('ownership failed');
    ownership.annotate.mockRejectedValueOnce(error);
    await expect(service.get(user)).rejects.toBe(error);
  });
});

describe('RecommendationsService award rows', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['ready', {}, true],
    ['needs_seeds', { state: 'needs_seeds' as const, sections: null }, true],
    ['building', undefined, true],
    ['source_off', {}, false],
  ])('appear while personal picks are %s', async (personal, overrides, enabled) => {
    const { service, config, awards, ownership } = setup(overrides);
    config.getConfig.mockResolvedValue({ audible: { enabled } });
    awards.current.mockResolvedValue([award('hugo')]);
    const response = await service.get(user);
    expect(response.personal).toBe(personal);
    expect(response.sections.map(({ id }) => id)).toEqual(personal === 'ready' ? ['for-you', 'award:hugo'] : ['award:hugo']);
    expect(ownership.annotate).toHaveBeenCalledOnce();
  });

  it('have the award, year and category as headings, without the stored match flag', async () => {
    const { service, awards } = setup();
    const [hugo, clarke] = [award('hugo'), award('clarke')];
    awards.current.mockResolvedValue([hugo, clarke]);
    const row = ({ items }: StoredAward) => items.map(({ item }) => ({ ...item, ebook: format, audiobook: format, awards: [] }));
    expect((await service.get(user)).sections).toStrictEqual([
      { id: 'award:hugo', kind: 'award', sources: ['wikipedia'], title: 'Hugo Award 2026', subtitle: 'Best Novel', items: row(hugo) },
      { id: 'award:clarke', kind: 'award', sources: ['wikipedia'], title: 'Arthur C. Clarke Award 2026', items: row(clarke) },
    ]);
  });

  it('come newest first by year, then month, then in the configured order', async () => {
    const { service, awards } = setup();
    awards.current.mockResolvedValue([
      award('womens_prize'),
      award('booker', 2025),
      award('clarke'),
      award('hugo'),
      award('world_fantasy', 2025),
      award('nebula'),
    ]);
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual([
      'award:hugo',
      'award:nebula',
      'award:clarke',
      'award:womens_prize',
      'award:world_fantasy',
      'award:booker',
    ]);
  });

  it('leave out an award that is no longer given', async () => {
    const { service, awards } = setup();
    awards.current.mockResolvedValue([award('rita', 2019), award('hugo')]);
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual(['award:hugo']);
  });

  it('are read only if refreshed in the last 30 days', async () => {
    const { service, awards, store } = setup();
    await service.get(user);
    const viewedAt = store.markViewed.mock.calls[0][1];
    expect(awards.current).toHaveBeenCalledExactlyOnceWith(new Date(viewedAt.getTime() - 30 * 24 * 60 * 60 * 1000));
  });

  it('keep a dismissed book', async () => {
    const { service, awards } = setup({ sections: [] });
    const { title, authors } = item;
    awards.current.mockResolvedValue([award('hugo', 2026, { title, authors, workKey: item.workKey })]);
    await service.dismiss(user, { title, authors });
    expect((await service.get(user)).sections).toMatchObject([{ id: 'award:hugo', items: [{ workKey: item.workKey }] }]);
  });

  it('share one ownership call with the personal rows, each keeping its own reason and Audible ID', async () => {
    const { service, awards, ownership } = setup({ sections: [{ ...section, items: [{ ...item, audibleId: 'B000000001' }, ...others] }] });
    const { title, authors, workKey: key } = item;
    awards.current.mockResolvedValue([
      award('hugo', 2026, { title, authors, workKey: key, audibleId: 'B000000002' }),
      award('nebula', 2026, { title, authors, workKey: key, audibleId: 'B000000001' }),
    ]);
    const { sections } = await service.get(user);
    expect(ownership.annotate).toHaveBeenCalledOnce();
    const copies = sections.flatMap(({ items }) => items.filter(({ workKey }) => workKey === key));
    expect(copies.map(({ audibleId, reason }) => [audibleId, reason?.kind])).toEqual([
      ['B000000001', 'seeds'],
      ['B000000002', 'award'],
      ['B000000001', 'award'],
    ]);
  });

  it('drop books the user may not see, and then empty rows', async () => {
    const { service, awards, ownership } = setup();
    awards.current.mockResolvedValue([award('hugo'), award('nebula')]);
    ownership.annotate.mockImplementation((items) =>
      Promise.resolve(items.filter(({ title }) => title.includes('nebula')).map((pick) => ({ ...pick, ebook: format, audiobook: format }))),
    );
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual(['award:nebula']);
  });

  it('leave the personal rows working when they cannot be read', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, awards } = setup({});
    awards.current.mockRejectedValue(new Error('Database unavailable'));
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [{ id: 'for-you' }] });
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('RecommendationsService with learning and lists', () => {
  function withLearning(overrides?: Partial<DiscoverUserState>) {
    const base = setup(overrides);
    const learning = {
      exposures: vi.fn<DiscoverLearningRepository['exposures']>().mockResolvedValue(() => 1),
      recordServed: vi.fn<DiscoverLearningRepository['recordServed']>().mockResolvedValue(undefined),
      rateNext: vi.fn<DiscoverLearningRepository['rateNext']>().mockResolvedValue([]),
      skipRate: vi.fn<DiscoverLearningRepository['skipRate']>().mockResolvedValue(undefined),
      clearExposure: vi.fn<DiscoverLearningRepository['clearExposure']>().mockResolvedValue(undefined),
      visibleBookIds: vi.fn<DiscoverLearningRepository['visibleBookIds']>().mockResolvedValue(new Set()),
      knownWorks: vi.fn<DiscoverLearningRepository['knownWorks']>().mockResolvedValue({ ids: new Map(), titles: new Map() }),
    };
    const lists = {
      current: vi.fn<ListStoreRepository['current']>().mockResolvedValue([]),
      goodreadsEnabled: vi.fn<ListStoreRepository['goodreadsEnabled']>().mockResolvedValue(true),
    };
    const permissions = { userHas: () => true } as unknown as PermissionService;
    const owners = new Map<string, number>();
    base.ownership.annotate.mockImplementation(async (items, _user, select) => {
      const visible = items.map((pick) => ({ ...pick, ebook: { ...format, ownedBookId: owners.get(pick.title) ?? null }, audiobook: format }));
      return select ? select(visible) : visible;
    });
    const service = new RecommendationsService(
      base.store,
      base.config,
      base.ownership,
      base.awards,
      base.catalog,
      base.mentions,
      learning,
      lists,
      permissions,
    );
    return { ...base, service, learning, lists, owners };
  }

  const events: LearnedEvent[] = [
    { kind: 'dismissed', title: 'Turned down', authors: ['A. Writer'], audibleId: null },
    { kind: 'requested', title: 'Asked for', authors: ['A. Writer'], audibleId: null },
    { kind: 'finished', title: 'Finished', authors: ['A. Writer'], audibleId: null, bookId: 5 },
  ];

  it('preserves the serialized legacy Discover answer', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
      const { service, lists, awards, learning } = withLearning({ summary: { weights: {}, events: [events[1]] } });
      const books = ['A Curated Book', 'Another Curated Book', 'Third Curated Book', 'Fourth Curated Book'].map((title) => ({
        title,
        authors: ['List Author'],
        seriesName: null,
        seriesIndex: null,
      }));
      lists.current.mockResolvedValue([
        {
          listId: 'npr:2025:sff',
          source: 'npr',
          lane: null,
          title: 'NPR Books We Love',
          year: 2025,
          publishedAt: null,
          url: 'https://apps.npr.org/best-books/',
          books,
          details: [],
          refreshedAt: new Date(),
        },
      ]);
      awards.current.mockResolvedValue([award('hugo')]);
      learning.rateNext.mockResolvedValue([{ bookId: 5, title: 'Finished', authors: ['A. Writer'] }]);
      expect(JSON.stringify(await service.get(user))).toMatchSnapshot();
    } finally {
      vi.useRealTimers();
    }
  });

  it('names dismissed and requested picks, which are never in the library, unless content filters apply', async () => {
    const { service, store, learning, ownership } = withLearning({ summary: { weights: {}, events } });
    store.dismissals.mockResolvedValue([{ ...events[0], workKey: workKey(events[0]) }]);
    learning.visibleBookIds.mockResolvedValue(new Set([5]));
    expect((await service.get(user)).learned).toEqual([
      { kind: 'dismissed', title: 'Turned down' },
      { kind: 'requested', title: 'Asked for' },
      { kind: 'finished', title: 'Finished' },
    ]);
    expect(ownership.visibleWorks).not.toHaveBeenCalledWith([events[0], events[1]], user);

    ownership.isRestricted.mockReturnValue(true);
    expect((await service.get(user)).learned).toEqual([{ kind: 'finished', title: 'Finished' }]);
    expect(ownership.visibleWorks).toHaveBeenCalledWith([events[0], events[1]], user);
  });

  it('keeps finished books in list and award rows marked read, counts them toward the minimum, and still drops other known books', async () => {
    const books = ['By id', 'By title', 'Given up', 'Plain one', 'Plain two'].map((title) => ({
      title,
      authors: [`Author of ${title}`],
      seriesName: null,
      seriesIndex: null,
    }));
    const list: StoredList = {
      listId: 'npr:2025:nonfiction',
      source: 'npr',
      lane: 'nonfiction',
      title: 'NPR Books We Love 2025: Nonfiction',
      year: 2025,
      publishedAt: null,
      url: 'https://apps.npr.org/best-books/',
      books,
      details: [],
      refreshedAt: new Date(),
    };
    const awardBook = { title: 'The hugo winner', authors: ['Award Author'] };
    const { service, lists, learning, awards, owners } = withLearning({ sections: [] });
    lists.current.mockResolvedValue([list]);
    awards.current.mockResolvedValue([award('hugo')]);
    owners.set('By id', 101);
    owners.set('Given up', 103);
    learning.knownWorks.mockResolvedValue({
      ids: new Map([
        [101, true],
        [103, false],
      ]),
      titles: new Map([
        ['by title', [{ title: 'by title', authors: books[1].authors, finished: true }]],
        ['the hugo winner', [{ title: 'the hugo winner', authors: awardBook.authors, finished: true }]],
      ]),
    });
    const { sections } = await service.get(user);
    const row = (kind: string) => sections.find((section) => section.kind === kind)?.items.map(({ title, read }) => [title, read ?? false]);
    expect(row('list')).toEqual([
      ['By id', true],
      ['By title', true],
      ['Plain one', false],
      ['Plain two', false],
    ]);
    expect(row('award')).toEqual([[awardBook.title, true]]);
    expect(learning.knownWorks).toHaveBeenCalledExactlyOnceWith(user.id, [101, 103], expect.arrayContaining(['By id', awardBook.title]));
  });

  it('never marks a personal pick read', async () => {
    const { service, learning } = withLearning({});
    learning.knownWorks.mockResolvedValue({ ids: new Map(), titles: new Map([[item.title.toLowerCase(), [{ ...item, finished: true }]]]) });
    const { sections } = await service.get(user);
    expect(sections[0].items.some((pick) => 'read' in pick)).toBe(false);
  });
});
