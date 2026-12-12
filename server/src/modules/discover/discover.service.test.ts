import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { unmatchedAwardItem } from './awards/award-matcher.service';
import type { AwardStoreRepository, StoredAward } from './awards/award-store.repository';
import type { AwardId } from './awards/award.config';
import type { DiscoverOwnershipService } from './discover-ownership.service';
import type { DiscoverStoreRepository, DiscoverUserState } from './discover-store.repository';
import { DiscoverService } from './discover.service';
import type { BuiltItem, BuiltSection } from './pipeline/pick-scoring';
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
const section: BuiltSection = { id: 'for-you', kind: 'for_you', title: 'For you', items: [item] };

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
  const store = {
    getState: vi.fn<DiscoverStoreRepository['getState']>().mockResolvedValue(state),
    markViewed: vi.fn<DiscoverStoreRepository['markViewed']>().mockResolvedValue(undefined),
    markDue: vi.fn<DiscoverStoreRepository['markDue']>().mockResolvedValue(undefined),
    dismissals: vi.fn<DiscoverStoreRepository['dismissals']>().mockResolvedValue([]),
    addDismissal: vi.fn<DiscoverStoreRepository['addDismissal']>().mockImplementation((_userId, work) => {
      store.dismissals.mockResolvedValue([work]);
      return Promise.resolve();
    }),
    removeDismissal: vi.fn<DiscoverStoreRepository['removeDismissal']>().mockImplementation(() => {
      store.dismissals.mockResolvedValue([]);
      return Promise.resolve();
    }),
  };
  const config = { getConfig: vi.fn().mockResolvedValue({ audible: { enabled: true } }) };
  const ownership = {
    annotate: vi
      .fn<DiscoverOwnershipService['annotate']>()
      .mockImplementation((items) => Promise.resolve(items.map((pick) => ({ ...pick, ebook: format, audiobook: format })))),
  };
  const awards = { current: vi.fn<AwardStoreRepository['current']>().mockResolvedValue([]) };
  return { service: new DiscoverService(store, config, ownership, awards), state, store, config, ownership, awards };
}

describe('DiscoverService', () => {
  it('records a first view before scheduling a build and returns immediately with building', async () => {
    const { service, store, ownership } = setup();
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', sections: [] });
    expect(store.markViewed).toHaveBeenCalledWith(user.id, expect.any(Date), true);
    expect(store.markDue).toHaveBeenCalledWith(user.id, store.markViewed.mock.calls[0][1]);
    expect(store.markViewed).toHaveBeenCalledBefore(store.markDue);
    expect(ownership.annotate).not.toHaveBeenCalled();
  });

  it('returns building for a row created by a previous view with no completed build', async () => {
    const { service, store } = setup({ state: 'needs_seeds', generatedAt: null, sections: null });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', sections: [] });
    expect(store.markDue).toHaveBeenCalledOnce();
  });

  it('returns a completed needs_seeds result', async () => {
    const { service, state, store } = setup({ state: 'needs_seeds', sections: null });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: state!.generatedAt!.toISOString(), personal: 'needs_seeds', sections: [] });
    expect(store.markDue).not.toHaveBeenCalled();
  });

  it('schedules stale data for replacement and returns its last successful timestamp', async () => {
    const generatedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    const { service, store, ownership } = setup({ generatedAt });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: generatedAt.toISOString(), personal: 'building', sections: [] });
    expect(store.markDue).toHaveBeenCalledWith(user.id, expect.any(Date));
    expect(ownership.annotate).not.toHaveBeenCalled();
  });

  it('reads Audible at request time and gives source_off priority without scheduling', async () => {
    const { service, state, store, config, ownership } = setup({});
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready' });
    config.getConfig.mockResolvedValue({ audible: { enabled: false } });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: state!.generatedAt!.toISOString(), personal: 'source_off', sections: [] });
    expect(store.markViewed).toHaveBeenCalledTimes(2);
    expect(store.markViewed).toHaveBeenLastCalledWith(user.id, expect.any(Date), false);
    expect(store.markDue).not.toHaveBeenCalled();
    expect(ownership.annotate).toHaveBeenCalledOnce();
    expect(state?.sections).toEqual([section]);
  });

  it('starts building on the first enabled visit after an initially disabled source', async () => {
    const { service, store, config } = setup();
    config.getConfig.mockResolvedValueOnce({ audible: { enabled: false } });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'source_off', sections: [] });
    expect(store.markDue).not.toHaveBeenCalled();
    store.getState.mockResolvedValue({
      userId: user.id,
      state: 'needs_seeds',
      generatedAt: null,
      sections: null,
      attemptedAt: null,
      dueAt: null,
      lastViewedAt: new Date(),
    });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: null, personal: 'building', sections: [] });
    expect(store.markDue).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('starts building on re-enable when the last good build had no saved picks', async () => {
    const generatedAt = new Date();
    const { service, store } = setup({ state: 'source_off', generatedAt, sections: [] });
    await expect(service.get(user)).resolves.toEqual({ generatedAt: generatedAt.toISOString(), personal: 'building', sections: [] });
    expect(store.markDue).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('shows fresh saved picks on re-enable and schedules a new build', async () => {
    const { service, store, state } = setup({ state: 'source_off' });
    await expect(service.get(user)).resolves.toEqual({
      generatedAt: state!.generatedAt!.toISOString(),
      personal: 'ready',
      sections: [{ ...section, items: [{ ...item, ebook: format, audiobook: format }] }],
    });
    expect(store.markDue).toHaveBeenCalledWith(user.id, expect.any(Date));
  });

  it('hides a dismissal without scheduling and marks the user due on undo', async () => {
    const { service, store, ownership, state } = setup({});
    const work = { title: 'The Pick', authors: ['A Writer'] };
    const key = workKey(work);
    expect(key).not.toBe(item.workKey);
    await expect(service.dismiss(user, work)).resolves.toEqual({ workKey: key });
    expect(store.addDismissal).toHaveBeenCalledWith(user.id, { ...work, workKey: key });
    expect(store.markDue).not.toHaveBeenCalled();
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [] });
    expect(ownership.annotate).not.toHaveBeenCalled();
    store.getState.mockResolvedValue({ ...state!, generatedAt: new Date(), sections: [{ ...section, items: [{ ...item }] }] });
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [] });
    await service.undoDismissal(user, key);
    expect(store.removeDismissal).toHaveBeenCalledWith(user.id, key);
    expect(store.markDue).toHaveBeenCalledExactlyOnceWith(user.id, expect.any(Date));
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [{ items: [{ workKey: item.workKey }] }] });
  });

  it('hides an author-less pick by its work key', async () => {
    const work = { title: item.title, authors: [] };
    const { service } = setup({ sections: [{ ...section, items: [{ ...item, ...work, workKey: workKey(work) }] }] });
    await service.dismiss(user, work);
    await expect(service.get(user)).resolves.toMatchObject({ personal: 'ready', sections: [] });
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

describe('DiscoverService award rows', () => {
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
    const row = ({ items }: StoredAward) => items.map(({ item }) => ({ ...item, ebook: format, audiobook: format }));
    expect((await service.get(user)).sections).toStrictEqual([
      { id: 'award:hugo', kind: 'award', title: 'Hugo Award 2026', subtitle: 'Best Novel', items: row(hugo) },
      { id: 'award:clarke', kind: 'award', title: 'Arthur C. Clarke Award 2026', items: row(clarke) },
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

  it('are read only if refreshed in the last 30 days', async () => {
    const { service, awards, store } = setup();
    await service.get(user);
    const viewedAt = store.markViewed.mock.calls[0][1];
    expect(awards.current).toHaveBeenCalledExactlyOnceWith(new Date(viewedAt.getTime() - 30 * 24 * 60 * 60 * 1000));
  });

  it('keep a dismissed book', async () => {
    const { service, awards } = setup({});
    const { title, authors } = item;
    awards.current.mockResolvedValue([award('hugo', 2026, { title, authors, workKey: item.workKey })]);
    await service.dismiss(user, { title, authors });
    expect((await service.get(user)).sections).toMatchObject([{ id: 'award:hugo', items: [{ workKey: item.workKey }] }]);
  });

  it('share one ownership call with the personal rows, each keeping its own reason and Audible ID', async () => {
    const { service, awards, ownership } = setup({ sections: [{ ...section, items: [{ ...item, audibleId: 'B000000001' }] }] });
    const { title, authors, workKey: key } = item;
    awards.current.mockResolvedValue([
      award('hugo', 2026, { title, authors, workKey: key, audibleId: 'B000000002' }),
      award('nebula', 2026, { title, authors, workKey: key, audibleId: 'B000000001' }),
    ]);
    const { sections } = await service.get(user);
    expect(ownership.annotate).toHaveBeenCalledOnce();
    expect(sections.flatMap(({ items }) => items.map(({ audibleId, reason }) => [audibleId, reason.kind]))).toEqual([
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
