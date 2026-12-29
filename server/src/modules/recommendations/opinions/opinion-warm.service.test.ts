import type { DiscoverSectionKind } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AwardMentionsService } from '../awards/award-mentions.service';
import { MemoryDiscoverCache } from '../discover-cache';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import type { GuardianClient } from '../lists/guardian.client';
import type { ListStoreRepository } from '../lists/list-store.repository';
import { opinionKey, type DiscoverOpinionsService, type OpinionSavedState } from './discover-opinions.service';
import type { OpinionWarmRepository } from './opinion-warm.repository';
import { OpinionWarmService, WARM_GUARDIAN_DAILY_CAP, WARM_SUMMARY_DAILY_CAP } from './opinion-warm.service';

vi.mock('../browse/highly-recommended', () => ({ highlyRecommended: vi.fn() }));
const { highlyRecommended } = await import('../browse/highly-recommended');

const item = (title: string, audibleId: string | null = null) => ({ workKey: title, title, authors: [`${title} Author`], audibleId });
const section = (kind: DiscoverSectionKind, ...titles: string[]) => ({
  kind,
  items: titles.map((title) => ({ title, authors: [`${title} Author`], audibleId: null })),
});
const NOW = Date.UTC(2026, 11, 13, 12);

describe('OpinionWarmService', () => {
  let cache: MemoryDiscoverCache;
  let warmed: { title: string; withSummary: boolean }[];
  const guardian = { enabled: true };
  const opinions = {
    warm: vi.fn<DiscoverOpinionsService['warm']>(),
    savedState: vi.fn<DiscoverOpinionsService['savedState']>(),
  };
  const pages = { savedPages: vi.fn<OpinionWarmRepository['savedPages']>() };
  let saved: Map<string, OpinionSavedState>;

  function create(nodeEnv = 'production') {
    return new OpinionWarmService(
      opinions as unknown as DiscoverOpinionsService,
      pages as unknown as OpinionWarmRepository,
      cache as unknown as DiscoverStoreRepository,
      guardian as GuardianClient,
      { browse: vi.fn().mockResolvedValue([]) } as unknown as ListStoreRepository,
      { lookup: vi.fn().mockResolvedValue(() => []) } as unknown as AwardMentionsService,
      { nodeEnv },
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    cache = new MemoryDiscoverCache();
    warmed = [];
    guardian.enabled = true;
    saved = new Map();
    pages.savedPages.mockResolvedValue([
      [section('list', 'Listed'), section('for_you', 'Mine')],
      [section('award', 'Awarded'), section('because_you_read', 'Yours', 'Mine')],
    ]);
    vi.mocked(highlyRecommended).mockReturnValue({ items: [item('Mine'), item('Praised')] } as unknown as ReturnType<typeof highlyRecommended>);
    opinions.savedState.mockImplementation((books) =>
      Promise.resolve(
        new Map(books.map((entry) => [opinionKey(entry), saved.get(entry.title) ?? { sourcesDue: true, summarized: false, needsTones: false }])),
      ),
    );
    opinions.warm.mockImplementation((entry, withSummary) => {
      warmed.push({ title: entry.title, withSummary });
      return Promise.resolve({ guardianAsked: guardian.enabled, summaryCalled: withSummary, summaryState: withSummary ? 'ready' : 'deferred' });
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('warms personal rows first, then list rows, then Highly recommended, one book a call, summarizing only Highly recommended', async () => {
    const service = create();
    for (let index = 0; index < 6; index++) await service.warmNext(NOW + index * 60_000);
    expect(warmed).toEqual([
      { title: 'Mine', withSummary: true },
      { title: 'Yours', withSummary: false },
      { title: 'Listed', withSummary: false },
      { title: 'Awarded', withSummary: false },
      { title: 'Praised', withSummary: true },
    ]);
    expect(await cache.get('opinion-warm', 'daily', '2026-12-13')).toEqual({ guardian: 5, summaries: 2 });
    expect(pages.savedPages).toHaveBeenCalledWith(new Date(NOW - 30 * 86_400_000), expect.any(Number));
  });

  it('skips books whose sources are saved and fresh, and summarizes a Highly recommended book with saved sources', async () => {
    for (const title of ['Mine', 'Yours', 'Listed', 'Awarded']) saved.set(title, { sourcesDue: false, summarized: true, needsTones: false });
    saved.set('Praised', { sourcesDue: false, summarized: false, needsTones: false });
    const service = create();
    expect(await service.warmNext(NOW)).toBe('summary');
    expect(await service.warmNext(NOW + 60_000)).toBeNull();
    expect(warmed).toEqual([{ title: 'Praised', withSummary: true }]);
  });

  it('counts a fetch from Audible alone against the same daily cap', async () => {
    opinions.warm.mockResolvedValue({ guardianAsked: false, audibleOnly: true, summaryCalled: false, summaryState: 'nothing' });
    await create().warmNext(NOW);
    expect(await cache.get('opinion-warm', 'daily', '2026-12-13')).toEqual({ guardian: 1, summaries: 0 });
  });

  it('deduplicates personal books before applying the warm plan cap', async () => {
    const listed = Array.from({ length: 2_000 }, (_, index) => `Listed book ${index}`);
    const mine = { title: 'Mine', authors: ['Mine Author'], audibleId: 'B012345678' };
    pages.savedPages.mockResolvedValue([
      [section('list', ...listed), { kind: 'for_you', items: Array.from({ length: 2_000 }, () => mine) }],
      [section('because_you_read', 'Yours')],
    ]);
    await create().warmNext(NOW);

    const [books] = opinions.savedState.mock.calls[0];
    expect(books).toHaveLength(2_000);
    expect(books.slice(0, 3)).toEqual([
      { title: 'Mine', author: 'Mine Author', audibleId: 'B012345678' },
      { title: 'Yours', author: 'Yours Author' },
      { title: listed[0], author: `${listed[0]} Author` },
    ]);
    expect(books.at(-1)?.title).toBe(listed[1997]);
  });

  it('rewrites toneless summaries after new ones, Highly recommended books first, within the same daily cap', async () => {
    for (const title of ['Mine', 'Listed', 'Awarded']) saved.set(title, { sourcesDue: false, summarized: true, needsTones: false });
    saved.set('Yours', { sourcesDue: false, summarized: true, needsTones: true });
    saved.set('Praised', { sourcesDue: false, summarized: true, needsTones: true });
    const service = create();
    for (let index = 0; index < 3; index++) await service.warmNext(NOW + index * 60_000);
    expect(warmed).toEqual([
      { title: 'Praised', withSummary: true },
      { title: 'Yours', withSummary: true },
    ]);
    expect(await cache.get('opinion-warm', 'daily', '2026-12-13')).toMatchObject({ summaries: 2 });

    warmed = [];
    await cache.set('opinion-warm', 'daily', '2026-12-14', { guardian: 0, summaries: WARM_SUMMARY_DAILY_CAP });
    const capped = create();
    expect(await capped.warmNext(NOW + 86_400_000)).toBeNull();
    expect(warmed).toEqual([]);
  });

  it('stops fetching sources at the daily Guardian cap but still writes summaries for books with saved sources', async () => {
    await cache.set('opinion-warm', 'daily', '2026-12-13', { guardian: WARM_GUARDIAN_DAILY_CAP, summaries: 0 });
    saved.set('Praised', { sourcesDue: false, summarized: false, needsTones: false });
    const service = create();
    expect(await service.warmNext(NOW)).toBe('summary');
    expect(await service.warmNext(NOW + 60_000)).toBeNull();
    expect(warmed).toEqual([{ title: 'Praised', withSummary: true }]);
    expect(WARM_GUARDIAN_DAILY_CAP).toBeLessThan(500);
  });

  it('writes no more than the daily summary cap and warms sources only once it is reached', async () => {
    await cache.set('opinion-warm', 'daily', '2026-12-13', { guardian: 0, summaries: WARM_SUMMARY_DAILY_CAP });
    const service = create();
    await service.warmNext(NOW);
    expect(warmed).toEqual([{ title: 'Mine', withSummary: false }]);
    expect(WARM_SUMMARY_DAILY_CAP).toBe(100);
  });

  it('ignores the Guardian cap when the Guardian is off', async () => {
    guardian.enabled = false;
    await cache.set('opinion-warm', 'daily', '2026-12-13', { guardian: WARM_GUARDIAN_DAILY_CAP, summaries: 0 });
    const service = create();
    expect(await service.warmNext(NOW)).toBe('summary');
  });

  it('does not try a book again within a day', async () => {
    opinions.warm.mockRejectedValue(new Error('down'));
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = create();
    for (let index = 0; index < 5; index++) await service.warmNext(NOW + index * 60_000);
    expect(opinions.warm).toHaveBeenCalledTimes(5);
    opinions.warm.mockClear();
    await service.warmNext(NOW + 2 * 3_600_000);
    expect(opinions.warm).not.toHaveBeenCalled();
    await service.warmNext(NOW + 86_400_000 + 3_600_000);
    expect(opinions.warm).toHaveBeenCalledOnce();
    expect(warn.mock.calls.map(([line]) => String(line))).toContainEqual(
      expect.stringMatching(/^\[discover\.opinions_warm\] \[fail\] operation=warm durationMs=\d+ errorClass=Error error="down" - .+$/),
    );
  });

  it('keeps warming saved pages when Highly recommended cannot be listed', async () => {
    vi.mocked(highlyRecommended).mockImplementation(() => {
      throw new Error('lists down');
    });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = create();
    expect(await service.warmNext(NOW)).toBe('sources');
    expect(warmed).toEqual([{ title: 'Mine', withSummary: false }]);
  });

  it('plans again only after an hour, even when the last plan found nothing to warm', async () => {
    pages.savedPages.mockResolvedValue([]);
    vi.mocked(highlyRecommended).mockReturnValue({ items: [] } as unknown as ReturnType<typeof highlyRecommended>);
    const service = create();
    for (let minute = 0; minute < 60; minute++) await service.warmNext(NOW + minute * 60_000);
    expect(pages.savedPages).toHaveBeenCalledOnce();
    await service.warmNext(NOW + 60 * 60_000);
    expect(pages.savedPages).toHaveBeenCalledTimes(2);
  });

  it('warms only on the process that takes the turn, and hands the turn on for the next minute', async () => {
    const lease = { claimLease: vi.fn().mockResolvedValue(false), releaseLease: vi.fn() };
    Object.assign(cache, lease);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const service = create();
    await service.tick();
    expect(pages.savedPages).not.toHaveBeenCalled();
    lease.claimLease.mockResolvedValue(true);
    await service.tick();
    expect(warmed).toHaveLength(1);
    const [[, , , claimedAt, until]] = lease.claimLease.mock.calls as [string, string, string, Date, Date][];
    expect(lease.releaseLease).toHaveBeenCalledExactlyOnceWith('opinion-warm', 'lease', 'turn', until, new Date(NOW + 50_000));
    expect(until.getTime()).toBeGreaterThan(claimedAt.getTime());
  });

  it('does nothing on its timer in the test environment', async () => {
    await create('test').tick();
    expect(pages.savedPages).not.toHaveBeenCalled();
  });
});
