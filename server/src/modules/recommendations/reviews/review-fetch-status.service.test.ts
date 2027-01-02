import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { discoverListsConfig } from '../lists/list.config';
import { GoodreadsReviewsService } from '../providers/goodreads-reviews.service';
import { RedditBookReviewsService } from '../threads/reddit-book-reviews.service';
import { RedditReadsRepository } from '../threads/reddit-reads.repository';
import { RedditClient } from '../threads/reddit.client';
import { RedditLookupFailuresService } from './reddit-lookup-failures.service';
import { REVIEW_FETCH_DEFAULTS, ReviewFetchSettingsService } from './review-fetch-settings.service';
import { ReviewFetchStatusService } from './review-fetch-status.service';
import { ReviewWantedRepository } from './review-wanted.repository';

const stop = { at: '2026-12-30T01:30:00.000Z', status: 403, reason: 'refused' };
const settings = { read: vi.fn(), set: vi.fn() };
const goodreads = { stopStatus: vi.fn(), restart: vi.fn().mockResolvedValue(undefined), backgroundChanged: vi.fn() };
const count = vi.fn().mockResolvedValue(120);
const recent = vi.fn();
const getReads = vi.fn().mockResolvedValue({ reads: 7, stopped: null });

describe('ReviewFetchStatusService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T00:30:00+01:00'));
    settings.read.mockResolvedValue({ ...REVIEW_FETCH_DEFAULTS, key: 'fake-key-do-not-return' });
    settings.set.mockImplementation((change: object) => Promise.resolve({ ...REVIEW_FETCH_DEFAULTS, ...change }));
    goodreads.stopStatus.mockResolvedValue({ lastStop: stop, off: true });
  });
  afterEach(() => vi.useRealTimers());

  async function service(store?: Pick<DiscoverStoreRepository, 'get' | 'set'>) {
    const module = await Test.createTestingModule({
      providers: [
        ReviewFetchStatusService,
        { provide: discoverListsConfig.KEY, useValue: { redditMonthlyReads: 950 } },
        { provide: ProviderConfigService, useValue: { getConfig: () => Promise.resolve({ goodreads: { enabled: false } }) } },
        { provide: DiscoverStoreRepository, useValue: store ?? {} },
        store ? ReviewFetchSettingsService : { provide: ReviewFetchSettingsService, useValue: settings },
        { provide: RedditLookupFailuresService, useValue: { recent } },
        { provide: GoodreadsReviewsService, useValue: goodreads },
        { provide: ReviewWantedRepository, useValue: { booksWithReviews: count } },
        { provide: RedditBookReviewsService, useValue: { backgroundStatus: () => Promise.resolve('stopped') } },
        { provide: RedditReadsRepository, useValue: { get: getReads } },
        store
          ? RedditClient
          : {
              provide: RedditClient,
              useValue: {
                status: () =>
                  Promise.resolve({
                    enabled: true,
                    month: '2026-12',
                    reads: 265,
                    cap: 1000,
                    reviewReads: 120,
                    reviewCap: 700,
                    stopped: 'credit',
                    key: 'fake-key-do-not-return',
                  }),
              },
            },
      ],
    }).compile();
    return module.get(ReviewFetchStatusService);
  }

  it('adds the Reddit lookup failures only when there are some', async () => {
    const failures = { count: 12, reason: 'timeout', at: '2026-12-29T20:00:00.000Z' };
    const status = await service();
    recent.mockResolvedValueOnce(undefined);
    expect((await status.get()).reddit).not.toHaveProperty('failures');
    recent.mockResolvedValueOnce(failures);
    expect((await status.get()).reddit.failures).toEqual(failures);
  });

  it('returns the switch, provider, count and persisted stop separately', async () => {
    const result = await (await service()).get();
    expect(result.goodreads).toEqual({ enabled: false, on: false, booksWithReviews: 120, lastStop: stop, off: true });
    expect(count).toHaveBeenCalledOnce();
    expect(getReads).toHaveBeenLastCalledWith('books:2026-12-29');
    expect(result.settings).toEqual(REVIEW_FETCH_DEFAULTS);
    expect(result.reddit).toEqual({
      enabled: true,
      month: '2026-12',
      reads: 265,
      cap: 1000,
      defaultReads: 950,
      reviewReads: 120,
      reviewCap: 700,
      readsKeptForOpens: 100,
      booksToday: 7,
      background: 'stopped',
      stopped: 'credit',
    });
    expect(JSON.stringify(result)).not.toContain('fake-key-do-not-return');
  });

  it('restarts without changing the saved settings', async () => {
    goodreads.stopStatus.mockResolvedValue({ lastStop: null, off: false });
    const result = await (await service()).save({ restartGoodreads: true });
    expect(goodreads.restart).toHaveBeenCalledOnce();
    expect(goodreads.backgroundChanged).not.toHaveBeenCalled();
    expect(settings.set).not.toHaveBeenCalled();
    expect(result.goodreads).toMatchObject({ lastStop: null, off: false });
  });

  it('updates the switch without restarting', async () => {
    const status = await service();
    const result = await status.save({ goodreadsReviews: false });
    expect(settings.set).toHaveBeenCalledExactlyOnceWith({ goodreadsReviews: false });
    expect(goodreads.restart).not.toHaveBeenCalled();
    expect(goodreads.backgroundChanged).toHaveBeenCalledExactlyOnceWith(false);
    expect(result.goodreads.on).toBe(false);
  });

  it('wakes the fill after saving an enabled switch', async () => {
    const result = await (await service()).save({ goodreadsReviews: true });
    expect(settings.set).toHaveBeenCalledExactlyOnceWith({ goodreadsReviews: true });
    expect(goodreads.backgroundChanged).toHaveBeenCalledExactlyOnceWith(true);
    expect(settings.set.mock.invocationCallOrder[0]).toBeLessThan(goodreads.backgroundChanged.mock.invocationCallOrder[0]);
    expect(result.goodreads.on).toBe(true);
  });

  it('returns the new cap and reserved allocation after an asynchronous settings write', async () => {
    let saved: object = { redditReadsPerMonth: 1_000 };
    const status = await service({
      get: <T>() => Promise.resolve(saved as T),
      set: async (_kind, _domain, _key, value) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        saved = value as object;
      },
    });

    expect((await status.get()).reddit.cap).toBe(1_000);
    const result = await status.save({ redditReadsPerMonth: 400 });
    expect(result.settings.redditReadsPerMonth).toBe(400);
    expect(result.reddit).toMatchObject({ cap: 400, reviewCap: 100, readsKeptForOpens: 14 });
  });
});
