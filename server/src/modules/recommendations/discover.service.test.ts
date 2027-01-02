import type { DiscoverSource } from '@bookorbit/types';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import type { AwardCatalogService } from './awards/award-catalog.service';
import { unmatchedAwardItem } from './awards/award-matcher.service';
import { indexAwardMentions, type AwardMentionsService } from './awards/award-mentions.service';
import type { AwardStoreRepository, StoredAward } from './awards/award-store.repository';
import type { AwardId } from './awards/award.config';
import { MemoryDiscoverCache } from './discover-cache';
import { TodaysPickService } from './todays-pick';
import { DISCOVER_CLAIM_LEASE_MS, DISCOVER_LIKE_BUILD_DELAY_MS } from './discover.constants';
import type { ItemWithSignalSeeds } from './discover-builder.service';
import type { DiscoverLearningRepository, LearnedEvent } from './discover-learning.repository';
import type { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverStoreRepository, type DiscoverUserState } from './discover-store.repository';
import type { BrowseHeaderDraft } from './browse/browse-header';
import { RecommendationsService, VISIBILITY_TTL_MS } from './discover.service';
import { listTitle, rawItem } from './lists/list-ranking';
import type { ListStoreRepository, StoredList } from './lists/list-store.repository';
import type { PermissionService } from '../../common/services/permission.service';
import type { BuiltItem, BuiltSection } from './pipeline/pick-scoring';
import type { LikedWork } from './pipeline/liked-work';
import { ReaderStateRepository } from './reader-state/reader-state.repository';
import { upstreamHash } from './reader-state/reader-work';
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
        summary: null,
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
    markAllDue: vi.fn<DiscoverStoreRepository['markAllDue']>().mockResolvedValue(undefined),
    markDue: vi.fn<DiscoverStoreRepository['markDue']>().mockResolvedValue(undefined),
    requestBuild: vi.fn<DiscoverStoreRepository['requestBuild']>().mockResolvedValue(true),
    dismissals: vi.fn<DiscoverStoreRepository['dismissals']>().mockResolvedValue([]),
    hideBook: vi.fn<ReaderStateRepository['hideBook']>().mockImplementation((_userId, work) => {
      liked.delete(work.workKey);
      store.dismissals.mockResolvedValue([{ ...work, createdAt: new Date() }]);
      return Promise.resolve();
    }),
    removeBook: vi.fn<ReaderStateRepository['removeBook']>().mockImplementation(() => {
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
  const readerState = {
    hideBook: store.hideBook,
    removeBook: store.removeBook,
    upstreamFilters: vi.fn<ReaderStateRepository['upstreamFilters']>().mockResolvedValue(() => false),
    savedBooks: vi.fn<ReaderStateRepository['savedBooks']>().mockResolvedValue(() => false),
  };
  const config = { getConfig: vi.fn().mockResolvedValue({ audible: { enabled: true } }) };
  const visibleWorks = vi.fn<DiscoverOwnershipService['visibleWorks']>().mockResolvedValue([]);
  const hiddenWorks = vi.fn<DiscoverOwnershipService['hiddenWorks']>().mockImplementation(async (works, user) => {
    const seen = await visibleWorks(works, user);
    return works.filter((work) => !seen.includes(work));
  });
  const ownership = {
    annotate: vi
      .fn<DiscoverOwnershipService['annotate']>()
      .mockImplementation((items) => Promise.resolve(items.map((pick) => ({ ...pick, ebook: format, audiobook: format })))),
    isRestricted: vi.fn<DiscoverOwnershipService['isRestricted']>().mockReturnValue(false),
    visibleWorks: visibleWorks as typeof visibleWorks & DiscoverOwnershipService['visibleWorks'],
    hiddenWorks: hiddenWorks as typeof hiddenWorks & DiscoverOwnershipService['hiddenWorks'],
  };
  const awards = {
    current: vi.fn<AwardStoreRepository['current']>().mockResolvedValue([]),
    history: vi.fn<AwardStoreRepository['history']>().mockResolvedValue([]),
  };
  const catalog = { list: vi.fn<AwardCatalogService['list']>(), years: vi.fn<AwardCatalogService['years']>() };
  const mentions = { lookup: vi.fn<AwardMentionsService['lookup']>().mockResolvedValue(indexAwardMentions([])) };
  const feel = {
    rankingEnabled: vi.fn().mockResolvedValue(false),
    setRankingEnabled: vi.fn().mockResolvedValue(undefined),
    profiles: vi.fn().mockResolvedValue(new Map()),
  };
  return {
    service: new RecommendationsService(store, config, ownership, awards, catalog, mentions, feel, readerState),
    readerState,
    state,
    store,
    config,
    ownership,
    awards,
    mentions,
    catalog,
    feel,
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
    store.dismissals.mockResolvedValue([{ ...sourced, createdAt: new Date() }]);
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
      summary: null,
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
        {
          ...section,
          title: 'Picked for you',
          sources: ['audible'],
          items: section.items.map((pick) => ({ ...pick, ebook: format, audiobook: format, awards: [] })),
        },
      ],
    });
    expect(store.requestBuild).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('honors upstream hashes and emits saved only on a saved For you item', async () => {
    const stale = { ...others[1], saved: true as const };
    const { service, readerState } = setup({ sections: [{ ...section, items: [item, others[0], stale, ...others.slice(2)] }] });
    const hidden = upstreamHash(item);
    readerState.upstreamFilters.mockResolvedValue((work) => upstreamHash(work) === hidden);
    readerState.savedBooks.mockResolvedValue((work) => work.workKey === others[0].workKey);
    const [{ items }] = (await service.get(user)).sections;
    expect(items.map(({ workKey }) => workKey)).toEqual(others.map(({ workKey }) => workKey));
    expect(items[0].saved).toBe(true);
    expect(items[1]).not.toHaveProperty('saved');
    expect(readerState.upstreamFilters).toHaveBeenCalledExactlyOnceWith(user.id);
  });

  it('hides a dismissal, schedules a build in two minutes and asks for a build on undo', async () => {
    const { service, store, state } = setup({});
    const work = { title: 'The Pick', authors: ['A Writer'] };
    const key = workKey(work);
    expect(key).not.toBe(item.workKey);
    const beforeDismissal = Date.now();
    await expect(service.dismiss(user, work)).resolves.toEqual({ workKey: key });
    expect(store.markDue.mock.calls[0][1].getTime()).toBeGreaterThanOrEqual(beforeDismissal + DISCOVER_LIKE_BUILD_DELAY_MS);
    expect(store.hideBook).toHaveBeenCalledWith(user.id, { ...work, workKey: key });
    const shown = async () => (await service.get(user)).sections.map(({ items }) => items.map(({ title }) => title));
    expect(await shown()).toEqual([others.map(({ title }) => title)]);
    store.getState.mockResolvedValue({ ...state!, generatedAt: new Date() });
    expect(await shown()).toEqual([others.map(({ title }) => title)]);
    store.markDue.mockClear();
    await service.undoDismissal(user, key);
    expect(store.removeBook).toHaveBeenCalledWith(user.id, key, 'hidden');
    expect(store.markDue).toHaveBeenCalledExactlyOnceWith(user.id, expect.any(Date));
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [{ items: [{ workKey: item.workKey }, {}, {}, {}, {}] }] });
  });

  it('marks a liked pick on the page, drops its dismissal, and asks for a build shortly', async () => {
    const { service, store } = setup({});
    const work = { title: item.title, authors: item.authors, audibleId: ' b08g9prs1k ' };
    await service.dismiss(user, work);
    store.markDue.mockClear();
    const before = Date.now();
    await expect(service.like(user, work)).resolves.toEqual({ workKey: item.workKey });
    expect(store.removeBook).toHaveBeenCalledWith(user.id, item.workKey, 'hidden');
    expect(store.addLike).toHaveBeenCalledWith(user.id, {
      workKey: item.workKey,
      title: item.title,
      authors: item.authors,
      seriesName: null,
      audibleId: 'B08G9PRS1K',
    });
    const [[, at]] = store.markDue.mock.calls;
    expect(at.getTime()).toBeGreaterThanOrEqual(before + 2 * 60_000);

    const [{ items }] = (await service.get(user)).sections;
    expect(items[0]).toMatchObject({ workKey: item.workKey, liked: true });
    expect(items.slice(1).some((shown) => 'liked' in shown)).toBe(false);

    store.markDue.mockClear();
    await service.undoLike(user, item.workKey);
    expect(store.removeLike).toHaveBeenCalledWith(user.id, item.workKey);
    expect(store.markDue).toHaveBeenCalledOnce();
    expect((await service.get(user)).sections[0].items[0]).not.toHaveProperty('liked');
  });

  it('marks a follow-up build due two minutes after a like during a claim', async () => {
    const now = new Date('2026-12-12T12:00:30Z');
    vi.useFakeTimers({ now });
    try {
      const attemptedAt = new Date('2026-12-12T12:00:00Z');
      const dueAt = new Date(attemptedAt.getTime() + DISCOVER_CLAIM_LEASE_MS);
      const { service, store } = setup({ attemptedAt, dueAt });
      const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
      query.mockResolvedValueOnce({ rows: [{ userId: user.id }] });
      const repository = new DiscoverStoreRepository(drizzle({ client: { query } as never }));
      store.markDue.mockImplementation((userId, at) => repository.markDue(userId, at));
      store.requestBuild.mockImplementation((userId, at) => repository.requestBuild(userId, at));
      await expect(repository.takeDue(attemptedAt, 1)).resolves.toEqual([user.id]);
      await service.like(user, item);
      await repository.saveBuild(user.id, { state: 'needs_seeds' }, attemptedAt, now);

      const next = new Date(now.getTime() + DISCOVER_LIKE_BUILD_DELAY_MS).toISOString();
      const [[, claimParams], [schedule, scheduleParams], [save]] = query.mock.calls;
      expect(claimParams).toContain(dueAt.toISOString());
      expect(scheduleParams).toEqual([next, user.id, next]);
      expect(schedule.text).not.toContain('"attempted_at"');
      expect(save.text).toContain('"due_at" is distinct from "discover_user_state"."attempted_at" + make_interval');
      expect(save.text).toContain('then least("discover_user_state"."due_at", excluded.due_at)');
    } finally {
      vi.useRealTimers();
    }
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
    expect(store.hideBook).toHaveBeenCalledWith(user.id, item);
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
    store.dismissals.mockResolvedValue([{ title: authorless.title, authors: [], workKey: 'a'.repeat(32), createdAt: new Date() }]);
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

  it('shows a taste row of three, and not to a reader who may not see the books its words name', async () => {
    const own = (title: string) => ({ title, authors: ['A. Writer'], audibleId: null });
    const row = (id: string, count: number, ...names: string[]): BuiltSection => ({
      ...section,
      id,
      kind: 'genre',
      title: id,
      items: others.slice(0, count),
      ...(names.length ? { names: names.map(own) } : {}),
    });
    const sections = [
      row('taste:1', 3, 'Seen', 'Seen too'),
      row('taste:2', 3, 'Seen', 'Hidden'),
      row('taste:3', 2, 'Seen'),
      row('taste-highly', 1),
      row('outside-usual', 1),
      row('genre:fantasy', 3),
    ];
    const { service, ownership } = setup({ sections });
    const browsed = (rows: BuiltSection[]) =>
      service.browseVisible(
        rows.map((built) => ({ ...built, source: 'for_you', year: null }) as unknown as BrowseHeaderDraft),
        user,
      );
    const open = await service.get(user);
    expect(open.sections.map(({ id }) => id)).toEqual(['taste:1', 'taste:2', 'taste-highly', 'outside-usual']);
    expect((await browsed(sections)).map(({ id }) => id)).toEqual(['taste:1', 'taste:2', 'taste-highly', 'outside-usual']);
    expect(JSON.stringify([open, await browsed(sections)])).not.toContain('"names"');

    ownership.isRestricted.mockReturnValue(true);
    ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title !== 'Hidden')));
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual(['taste:1', 'taste-highly', 'outside-usual']);
    expect((await browsed(sections)).map(({ id }) => id)).toEqual(['taste:1', 'taste-highly', 'outside-usual']);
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

describe('RecommendationsService feel ranking', () => {
  it.each([true, false])('marks saved Discover state due immediately after saving enabled=%s', async (enabled) => {
    const { service, store, feel } = setup();
    const before = Date.now();
    await expect(service.setFeelRanking(enabled)).resolves.toEqual({ enabled });
    expect(feel.setRankingEnabled).toHaveBeenCalledExactlyOnceWith(enabled);
    expect(store.markAllDue).toHaveBeenCalledExactlyOnceWith(expect.any(Date));
    expect(store.markAllDue.mock.calls[0][0].getTime()).toBeGreaterThanOrEqual(before);
    expect(feel.setRankingEnabled.mock.invocationCallOrder[0]).toBeLessThan(store.markAllDue.mock.invocationCallOrder[0]);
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

  it('hides a dismissed book from home awards before any personal build and keeps it in the award years', async () => {
    const { service, awards, catalog } = setup();
    const { title, authors } = item;
    awards.current.mockResolvedValue([award('hugo', 2026, { title, authors, workKey: item.workKey })]);
    await service.dismiss(user, { title, authors });
    expect((await service.get(user)).sections).toEqual([]);
    const full = { years: [{ year: 2026, items: [item] }] } as unknown as Awaited<ReturnType<AwardCatalogService['years']>>;
    catalog.years.mockResolvedValue(full);
    await expect(service.getAwardYears('hugo', undefined, 10, user)).resolves.toBe(full);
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
  function withLearning(
    overrides?: Partial<DiscoverUserState>,
    { daily, switchedOn = false }: { daily?: TodaysPickService; switchedOn?: boolean } = {},
  ) {
    const base = setup(overrides);
    const learning = {
      exposures: vi.fn<DiscoverLearningRepository['exposures']>().mockResolvedValue(() => 1),
      recordServed: vi.fn<DiscoverLearningRepository['recordServed']>().mockResolvedValue(undefined),
      rateNext: vi.fn<DiscoverLearningRepository['rateNext']>().mockResolvedValue([]),
      skipRate: vi.fn<DiscoverLearningRepository['skipRate']>().mockResolvedValue(undefined),
      clearExposure: vi.fn<DiscoverLearningRepository['clearExposure']>().mockResolvedValue(undefined),
      visibleBookIds: vi.fn<DiscoverLearningRepository['visibleBookIds']>().mockResolvedValue(new Set()),
      knownWorks: vi.fn<DiscoverLearningRepository['knownWorks']>().mockResolvedValue({ ids: new Map(), titles: new Map() }),
      opinionsChangedSince: vi.fn<DiscoverLearningRepository['opinionsChangedSince']>().mockResolvedValue(false),
    };
    const lists = {
      current: vi.fn<ListStoreRepository['current']>().mockResolvedValue([]),
      goodreadsEnabled: vi.fn<ListStoreRepository['goodreadsEnabled']>().mockResolvedValue(true),
    };
    const permissions = { userHas: () => true } as unknown as PermissionService;
    const owners = new Map<string, number>();
    const answer = () => Promise.resolve({ enabled: switchedOn, connectionId: 1, model: 'm' });
    const tastes = { get: vi.fn(answer), read: vi.fn(answer) };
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
      base.feel,
      base.readerState,
      learning,
      lists,
      permissions,
      daily,
      undefined,
      tastes,
    );
    return { ...base, service, learning, lists, owners, tastes };
  }

  it.each([false, true])('keeps a row that names a liked book in no library, restricted=%s, on the page and in browse', async (restricted) => {
    const own = (title: string) => ({ title, authors: ['A. Writer'], audibleId: null });
    const row = (id: string, ...names: string[]): BuiltSection => ({
      ...section,
      id,
      kind: 'genre',
      title: id,
      items: others.slice(0, 3),
      names: names.map(own),
    });
    const sections = [row('taste:unowned', 'Liked, in no library'), row('taste:hidden', 'Hidden')];
    const { service, ownership } = withLearning({ sections }, { switchedOn: true });
    ownership.isRestricted.mockReturnValue(restricted);
    ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works));
    ownership.hiddenWorks.mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title === 'Hidden')));
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual(['taste:unowned']);
    const browsed = await service.browseVisible(
      sections.map((built) => ({ ...built, source: 'for_you', year: null }) as unknown as BrowseHeaderDraft),
      user,
    );
    expect(browsed.map(({ id }) => id)).toEqual(['taste:unowned']);
  });

  it('names a row’s books as it did before while the new engine is off', async () => {
    const own = (title: string) => ({ title, authors: ['A. Writer'], audibleId: null });
    const row: BuiltSection = { ...section, id: 'taste:named', kind: 'genre', title: 'named', items: others.slice(0, 3), names: [own('Seen')] };
    const { service, ownership } = withLearning({ sections: [row] });
    ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title === 'Seen')));
    expect((await service.get(user)).sections.map(({ id }) => id)).toEqual(['taste:named']);
    ownership.visibleWorks.mockResolvedValue([]);
    ownership.visibleWorks.mockClear();
    const [browsed] = await service.browseVisible([{ ...row, source: 'for_you', year: null } as unknown as BrowseHeaderDraft], user);
    expect(browsed).toBeUndefined();
    expect(ownership.hiddenWorks).not.toHaveBeenCalled();
  });

  it.each([
    ['a taste row', { ...section, id: 'taste:east', kind: 'genre' as const }],
    ['a For you row made by taste', { ...section, items: section.items.map((one) => ({ ...one, latelyTaste: 0 })) }],
  ])('asks for a new build at once on a visit to %s saved before the engine was switched off', async (_, saved) => {
    const { service, store } = withLearning({ sections: [saved], generatedAt: new Date() });
    await service.get(user);
    expect(store.requestBuild).toHaveBeenCalledExactlyOnceWith(user.id, new Date(0));
  });

  it('puts a reader first only once after the switch is turned off, however long the taste page stays', async () => {
    const taste: BuiltSection = { ...section, id: 'taste:east', kind: 'genre' };
    const { service, store } = withLearning({ sections: [taste], generatedAt: new Date() });
    for (let visit = 0; visit < 3; visit++) await service.get(user);
    expect(store.requestBuild).toHaveBeenCalledExactlyOnceWith(user.id, new Date(0));
  });

  it('leaves a saved page alone while the engine is on, and a page made without tastes while it is off', async () => {
    const taste: BuiltSection = { ...section, id: 'taste:east', kind: 'genre' };
    for (const [sections, switchedOn] of [
      [[taste], true],
      [[section], false],
    ] as const) {
      const { service, store } = withLearning({ sections: [...sections], generatedAt: new Date() }, { switchedOn });
      await service.get(user);
      expect(store.requestBuild).not.toHaveBeenCalled();
    }
  });

  it('serves saved moods once for old personal and award rows with feel ranking off', async () => {
    const { service, awards, feel } = withLearning({});
    const storedAward = award('hugo');
    const awardItem = storedAward.items[0].item;
    awards.current.mockResolvedValue([storedAward]);
    const profile = (axes: Record<string, { value: number; confidence: number }>) => ({ version: 1, themes: [], axes });
    feel.profiles.mockResolvedValue(
      new Map([
        [workKey(item), profile({ humour: { value: 0.9, confidence: 1 } })],
        [workKey(awardItem), profile({ tone: { value: 0.1, confidence: 1 } })],
      ]),
    );
    const { sections } = await service.get(user);
    expect(sections[0].items[0].moods).toEqual(['funny']);
    expect(sections[0].items[1]).not.toHaveProperty('moods');
    expect(sections.find(({ kind }) => kind === 'award')?.items[0].moods).toEqual(['dark']);
    expect(feel.profiles).toHaveBeenCalledOnce();
    expect(feel.rankingEnabled).not.toHaveBeenCalled();
  });

  it.each([
    ['another book of its series by a catalogue author', { title: 'One', authors: ['Ann Bee'], seriesName: 'Saga Name' }],
    ['the same book by a catalogue author', { title: 'Two', authors: ['Ann Bee'] }],
  ])('leaves out a list book served with the catalogue’s authors after the reader turned down %s', async (_, dismissed) => {
    const listed = ['Two', ...Array.from({ length: 12 }, (_, index) => `Filler ${index}`)];
    const books = listed.map((title) => ({
      title,
      authors: [title === 'Two' ? 'Cy Dee' : `Author of ${title}`],
      seriesName: null,
      seriesIndex: null,
    }));
    const list: StoredList = {
      listId: 'npr:2025:sff',
      source: 'npr',
      title: 'NPR',
      lane: 'nonfiction',
      url: 'https://apps.npr.org/best-books/',
      year: 2025,
      publishedAt: null,
      refreshedAt: new Date(),
      books,
      details: [],
    };
    const details = books.map((book, index) => {
      const detail = rawItem(list, book, index);
      const saga = book.title === 'Two';
      const catalog = {
        ...listTitle(detail),
        language: 'en',
        ...(saga ? { authors: ['Ann Bee', 'Cy Dee'], series: [{ asin: null, name: 'Saga Name', index: '1' }] } : {}),
      };
      return { ...detail, catalog };
    });
    const { service, lists, store } = withLearning();
    lists.current.mockResolvedValue([{ ...list, details }]);
    const served = async () => (await service.get(user)).sections.flatMap(({ items }) => items.map(({ title }) => title));
    expect(await served()).toContain('Two');
    store.dismissals.mockResolvedValue([{ ...dismissed, createdAt: new Date() }]);
    const after = await served();
    expect(after).toContain('Filler 0');
    expect(after).not.toContain('Two');
  });

  it('renames a saved For you row so it does not repeat the view name', async () => {
    const { service } = setup({});
    expect((await service.get(user)).sections.find(({ kind }) => kind === 'for_you')?.title).toBe('Picked for you');
  });

  it('keeps today across rotation and rebuilds, refreshes ownership and requests, and replaces a dismissal', async () => {
    const now = new Date(2026, 11, 20, 18);
    vi.useFakeTimers({ now });
    const daily = new TodaysPickService(new MemoryDiscoverCache());
    const items = Array.from({ length: 9 }, (_, index) => pick(`Daily ${index}`));
    const { service, learning, store, state, ownership, owners } = withLearning(
      {
        sections: [
          { ...section, items },
          { ...section, id: 'genre', kind: 'genre', items },
        ],
      },
      { daily },
    );
    const head = new Set(items.slice(0, 4).map(({ workKey }) => workKey));
    learning.exposures.mockResolvedValue((key) => (head.has(key) ? 0.35 : 1));
    const first = await service.get(user);
    expect(first.today).toMatchObject({ day: '2026-12-20', sectionId: section.id, item: { workKey: items[4].workKey } });
    expect(first.sections.find(({ id }) => id === section.id)?.items.map(({ workKey }) => workKey)).toContain(items[4].workKey);
    expect(learning.recordServed).toHaveBeenLastCalledWith(
      user.id,
      [expect.objectContaining({ kind: 'for_you', items: [first.today?.item] }), ...first.sections],
      now,
      true,
    );

    learning.exposures.mockResolvedValue(() => 1);
    const requested = { ...format, requestId: 51, requestStatus: 'pending' as const };
    ownership.annotate.mockImplementation((works) =>
      Promise.resolve(
        works.map((work) => ({
          ...work,
          ebook: { ...format, ownedBookId: owners.get(work.title) ?? null },
          audiobook: work.workKey === items[4].workKey ? requested : format,
        })),
      ),
    );
    owners.set(items[4].title, 8);
    const requestedToday = (await service.get(user)).today;
    expect(requestedToday?.item).toMatchObject({ workKey: items[4].workKey, ebook: { ownedBookId: 8 }, audiobook: requested });
    store.getState.mockResolvedValue({ ...state!, sections: [{ ...section, items: items.filter((_, index) => index !== 4) }] });
    expect((await service.get(user)).today?.item).toMatchObject({ workKey: items[4].workKey, ebook: { ownedBookId: 8 }, audiobook: requested });
    await service.dismiss(user, items[4]);
    expect((await service.get(user)).today?.item.workKey).toBe(items[0].workKey);
    vi.setSystemTime(new Date(2026, 11, 21, 0, 5));
    expect((await service.get(user)).today?.day).toBe('2026-12-21');
  });

  it('restores an owned series continuation to its NPR row', async () => {
    const books = ['Sequel', 'First Pick', 'Second Pick', 'Third Pick', 'Fourth Pick'].map((title) => ({
      title,
      authors: ['Author'],
      seriesName: title === 'Sequel' ? 'A series' : null,
      seriesIndex: title === 'Sequel' ? '2' : null,
    }));
    const sequel = { ...pick(books[0].title), ...books[0], workKey: workKey(books[0]) };
    const { service, lists, owners, learning } = withLearning({
      sections: [{ id: 'series', kind: 'series', title: 'Series', items: [sequel] }],
    });
    lists.current.mockResolvedValue([
      {
        listId: 'npr:2025:sff',
        source: 'npr',
        title: 'NPR',
        lane: null,
        year: 2025,
        publishedAt: null,
        url: 'https://example.com',
        books,
        details: [],
        refreshedAt: new Date(),
      },
    ]);
    const first = await service.get(user);
    expect(first.sections.find(({ kind }) => kind === 'list')?.items.map(({ workKey }) => workKey)).not.toContain(sequel.workKey);
    expect(first.sections.find(({ kind }) => kind === 'series')?.items[0].workKey).toBe(sequel.workKey);
    owners.set(sequel.title, 8);
    learning.knownWorks.mockResolvedValue({ ids: new Map([[8, true]]), titles: new Map() });
    const next = await service.get(user);
    expect(next.sections.find(({ kind }) => kind === 'series')).toBeUndefined();
    expect(next.sections.find(({ kind }) => kind === 'list')?.items.map(({ workKey }) => workKey)).toContain(sequel.workKey);
  });

  it('keeps today in its row, so older clients that ignore today still see the book', async () => {
    const daily = new TodaysPickService(new MemoryDiscoverCache());
    const storedAward = award('hugo', 2025, item);
    const { service, store, awards, state } = withLearning({}, { daily });
    awards.current.mockResolvedValue([storedAward]);
    const first = await service.get(user);
    expect(first.today?.item.workKey).toBe(item.workKey);
    expect(first.sections.find(({ kind }) => kind === 'award')?.items.map(({ workKey }) => workKey)).toEqual([item.workKey]);

    store.getState.mockResolvedValue({ ...state!, sections: [{ id: 'series', kind: 'series', title: 'Series', items: [item] }] });
    const next = await service.get(user);
    expect(next.today?.item.workKey).toBe(item.workKey);
    expect(next.sections.map(({ kind, items }) => [kind, items.length])).toEqual([['series', 1]]);
  });

  it('replaces a saved Goodreads pick when Goodreads is turned off after a same-day rebuild', async () => {
    const daily = new TodaysPickService(new MemoryDiscoverCache());
    const fromGoodreads = { ...item, voteSources: ['goodreads' as const] };
    const { service, store, lists, state } = withLearning({ sections: [{ ...section, items: [fromGoodreads, ...others] }] }, { daily });
    expect((await service.get(user)).today?.item.workKey).toBe(item.workKey);

    store.getState.mockResolvedValue({ ...state!, sections: [{ ...section, items: others }] });
    lists.goodreadsEnabled.mockResolvedValue(false);
    expect((await service.get(user)).today?.item.workKey).toBe(others[0].workKey);
  });

  it('keeps a saved Audible pick with an optional Goodreads vote when Goodreads is turned off', async () => {
    const daily = new TodaysPickService(new MemoryDiscoverCache());
    const fromAudible = {
      ...item,
      goodreadsSeed: { title: 'Another seed', authors: ['Author'], audibleId: null },
      voteSources: ['audible' as const, 'goodreads' as const],
      signals: [{ kind: 'seeds' as const, seedTitle: 'Another seed', otherSeedCount: 0, source: 'goodreads' as const }],
    };
    const { service, store, lists, state, ownership } = withLearning({ sections: [{ ...section, items: [fromAudible, ...others] }] }, { daily });
    ownership.visibleWorks.mockImplementation((works) => Promise.resolve(works));
    expect((await service.get(user)).today?.item).toMatchObject({ workKey: item.workKey, signals: fromAudible.signals });

    store.getState.mockResolvedValue({ ...state!, sections: [{ ...section, items: others }] });
    lists.goodreadsEnabled.mockResolvedValue(false);
    expect((await service.get(user)).today?.item.workKey).toBe(item.workKey);
  });

  it.each(['get', 'set'] as const)('serves all rows when the today cache fails to %s', async (method) => {
    const cache = new MemoryDiscoverCache();
    vi.spyOn(cache, method).mockRejectedValueOnce(new Error('Unavailable'));
    const { service } = withLearning({}, new TodaysPickService(cache));
    const response = await service.get(user);
    expect(response.today).toBeUndefined();
    expect(response.sections[0].items).toHaveLength(section.items.length);
  });

  it('rotates only the head of personal rows, keeps the saved tail, and still removes dismissals', async () => {
    const items = Array.from({ length: 10 }, (_, index) => pick(`Pick ${index}`));
    const rotating = ['for_you', 'because_you_read', 'more_like', 'lighter', 'genre'] as const;
    const fixed = ['series', 'list', 'award'] as const;
    const seriesItems = items.map((_, index) => pick(`Series ${index}`));
    const sections = [...rotating, ...fixed].map((kind) => ({ ...section, id: kind, kind, items: kind === 'series' ? seriesItems : items }));
    const { service, learning } = withLearning({ sections });
    const rotated = new Set(items.slice(0, 4).map(({ workKey }) => workKey));
    learning.exposures.mockResolvedValue((key) => (rotated.has(key) ? 0.35 : 1));
    const get = () => service.personalBuild(user, new Date());
    const first = (await get()).picks;
    for (const row of first.slice(0, rotating.length)) {
      expect(row.items).toEqual([...items.slice(4, 8), ...items.slice(0, 4), ...items.slice(8)]);
    }
    expect(first.find(({ kind }) => kind === 'series')?.items).toEqual(seriesItems);
    for (const row of first.slice(rotating.length + 1)) expect(row.items).toEqual(items);
    learning.exposures.mockResolvedValue(() => 1);
    expect((await get()).picks[0].items).toEqual(items);
    await service.dismiss(user, items[0]);
    expect((await get()).picks[0].items).toEqual(items.slice(1));
  });

  it('applies exposure to a four-book lately row without removing any book', async () => {
    const items = Array.from({ length: 4 }, (_, index) => ({ ...pick(`Paper Harbour ${index}`), latelyScore: 50, latelyTaste: index }));
    const { service, learning } = withLearning({ sections: [{ ...section, id: 'taste-lately', kind: 'genre', items }] });
    learning.exposures.mockResolvedValue((key) => (key === items[0].workKey ? 0.5 : 1));
    const shown = await service.get(user);
    expect(shown.sections[0].items.map(({ workKey }) => workKey)).toEqual([...items.slice(1), items[0]].map(({ workKey }) => workKey));
    expect(shown.sections[0].items.every((item) => !('latelyScore' in item) && !('latelyTaste' in item))).toBe(true);
    expect(learning.recordServed).toHaveBeenCalled();
  });

  it('uses saved score for rotation and keeps the saved order before any head has been shown', async () => {
    const score = (points: number) => {
      const part = { points, max: 20 };
      return { readers: part, taste: part, reception: part, critics: part, awards: part, lane: part };
    };
    const items = [5, 5, 5, 5, 5, 15].map((points, index) => pick(`Scored ${index}`, { score: score(points) }));
    const { service, learning } = withLearning({ sections: [{ ...section, items }] });
    const get = async () => (await service.personalBuild(user, new Date())).picks[0].items;
    expect(await get()).toEqual(items);
    const exposure = vi.fn<(key: string, strength: number) => number>((key) => (key === items[0].workKey ? 0.35 : 1));
    learning.exposures.mockResolvedValue(exposure);
    expect(await get()).toEqual([items[1], items[2], items[3], items[5], items[0], items[4]]);
    expect(exposure).toHaveBeenCalledWith(items[5].workKey, 0.9);
  });

  it('keeps the same top four across reloads on one day', async () => {
    const items = Array.from({ length: 10 }, (_, index) => pick(`Daily ${index}`));
    const { service, learning } = withLearning({ sections: [{ ...section, items }] });
    const shownToday = new Set<string>();
    const yesterday = new Set(items.slice(0, 4).map(({ workKey }) => workKey));
    learning.exposures.mockImplementation(() => Promise.resolve((key: string) => (shownToday.has(key) ? 1 : yesterday.has(key) ? 0.35 : 1)));
    learning.recordServed.mockImplementation((_userId, served) => {
      for (const { items: row } of served) for (const { workKey } of row.slice(0, 4)) shownToday.add(workKey);
      return Promise.resolve();
    });
    const topFour = async () => (await service.get(user)).sections[0].items.slice(0, 4).map(({ workKey }) => workKey);
    const first = await topFour();
    expect(first).toEqual(items.slice(4, 8).map(({ workKey }) => workKey));
    expect(await topFour()).toEqual(first);
    expect(await topFour()).toEqual(first);
  });

  it('checks the work behind each named feel signal and strips the saved identities', async () => {
    const seed = { title: 'Visible Seed', authors: ['Visible Author'], audibleId: null };
    const signals = [
      { kind: 'comparison', seedTitle: seed.title, by: 'reader' },
      { kind: 'shared_lists', seedTitle: seed.title, count: 2, from: 'lists' },
      { kind: 'feel', seedTitle: seed.title, traits: ['dark'] },
    ] as const;
    const items: ItemWithSignalSeeds[] = signals.map((signal, i) => ({
      ...others[i],
      signals: [{ ...signal } as NonNullable<BuiltItem['signals']>[number]],
      signalSeeds: [seed],
    }));
    const { service, ownership } = withLearning({ sections: [{ ...section, items: [...items, item, others[3]] }] });
    expect((await service.get(user)).sections[0].items.slice(0, 3).map(({ signals }) => signals)).toEqual([[], [], []]);
    ownership.visibleWorks.mockResolvedValue([seed]);
    const shown = (await service.get(user)).sections[0].items.slice(0, 3);
    expect(shown.map(({ signals }) => signals)).toEqual(signals.map((signal) => [signal]));
    expect(shown.every((item) => !('signalSeeds' in item))).toBe(true);
  });

  it('asks for new picks shortly after the reader rates or finishes a book, and not otherwise', async () => {
    const { service, store, learning, state } = withLearning({});
    await service.get(user);
    expect(learning.opinionsChangedSince).toHaveBeenCalledWith(user.id, state!.generatedAt);
    expect(store.requestBuild).not.toHaveBeenCalled();
    learning.opinionsChangedSince.mockResolvedValue(true);
    const before = Date.now();
    await service.get(user);
    const at = store.requestBuild.mock.calls[0][1];
    expect(at.getTime()).toBeGreaterThanOrEqual(before + DISCOVER_LIKE_BUILD_DELAY_MS);
  });

  it('reads opinion changes from the last attempt when an empty build kept the older picks', async () => {
    const generatedAt = new Date(Date.now() - 3 * 86_400_000);
    const attemptedAt = new Date(Date.now() - 60_000);
    const { service, learning } = withLearning({ generatedAt, attemptedAt });
    await service.get(user);
    expect(learning.opinionsChangedSince).toHaveBeenCalledWith(user.id, attemptedAt);
  });

  it('asks for new picks shortly after a pick is turned down', async () => {
    const { service, store } = withLearning({});
    await service.dismiss(user, { title: item.title, authors: item.authors });
    expect(store.markDue).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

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
    store.dismissals.mockResolvedValue([{ ...events[0], workKey: workKey(events[0]), createdAt: new Date() }]);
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
