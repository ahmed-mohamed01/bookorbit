import { NotificationType, Permission } from '@bookorbit/types';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationService } from '../../notification/notification.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { RedditBookReviewsService } from '../threads/reddit-book-reviews.service';
import { RedditClient } from '../threads/reddit.client';
import { RedditLookupFailuresService } from './reddit-lookup-failures.service';
import { ReviewFetchSettingsService } from './review-fetch-settings.service';

const HOUR = 60 * 60_000;
const saved = new Map<string, string>();
const store = {
  get: vi.fn((...key: string[]) => {
    const raw = saved.get(key.join('|'));
    return Promise.resolve(raw === undefined ? undefined : (JSON.parse(raw) as unknown));
  }),
  set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
    saved.set([kind, domain, key].join('|'), JSON.stringify(value));
    return Promise.resolve();
  }),
};
const notify = vi.fn();
const status = vi.fn();

async function boot() {
  const reviews: Pick<RedditBookReviewsService, 'onLookupFailed' | 'onRead'> = {};
  const module = await Test.createTestingModule({
    providers: [
      RedditLookupFailuresService,
      { provide: RedditBookReviewsService, useValue: reviews },
      { provide: DiscoverStoreRepository, useValue: store },
      { provide: NotificationService, useValue: { notify } },
      { provide: RedditClient, useValue: { status } },
      { provide: ReviewFetchSettingsService, useValue: { read: () => Promise.resolve({}) } },
    ],
  }).compile();
  await module.init();
  return { module, reviews, service: module.get(RedditLookupFailuresService) };
}

async function fail(service: RedditLookupFailuresService, times: number) {
  for (let index = 0; index < times; index++) await service.record('timeout');
}

describe('RedditLookupFailuresService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saved.clear();
    notify.mockResolvedValue(undefined);
    status.mockResolvedValue({ reads: 265, cap: 1000 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('listens to the lookup without returning anything to wait for, and stops listening on shutdown', async () => {
    const { module, reviews, service } = await boot();
    expect(reviews.onLookupFailed?.('rate_limit')).toBeUndefined();
    await expect(service.recent()).resolves.toEqual({ count: 1, reason: 'rate_limit', at: '2026-12-30T10:00:00.000Z' });
    await module.close();
    expect(reviews.onLookupFailed).toBeUndefined();
  });

  it('tells the admins once at 51, not at 50, and not again up to 200', async () => {
    const { service } = await boot();
    await fail(service, 50);
    expect(notify).not.toHaveBeenCalled();
    await service.record('server_error');
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      type: NotificationType.RedditLookupsFailing,
      title: 'Reddit lookups are failing',
      message: '51 Reddit lookups failed in the last 24 hours. Latest: Reddit had a server error. 265 of 1000 paid Reddit reads used this month.',
      actionUrl: '/settings/fork/discovery',
      meta: { count: 51, reason: 'server_error', reads: 265, cap: 1000 },
      scope: { kind: 'permission', permission: Permission.ManageAppSettings },
    });
    await fail(service, 149);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('tells again only after time drops the count to 50 and it rises once more, across restarts', async () => {
    const first = await boot();
    await fail(first.service, 1);
    vi.advanceTimersByTime(HOUR);
    await fail(first.service, 50);
    expect(notify).toHaveBeenCalledOnce();
    await first.module.close();

    const { service } = await boot();
    await fail(service, 1);
    expect(notify).toHaveBeenCalledOnce();
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'));
    await expect(service.recent()).resolves.toMatchObject({ count: 51 });
    await fail(service, 1);
    expect(notify).toHaveBeenCalledOnce();
    vi.setSystemTime(new Date('2026-12-31T11:00:00Z'));
    await expect(service.recent()).resolves.toMatchObject({ count: 1 });
    await fail(service, 49);
    expect(notify).toHaveBeenCalledOnce();
    await fail(service, 1);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('notices a drop at the next failure, and exactly 50 left counts as a drop', async () => {
    const { service } = await boot();
    await fail(service, 1);
    vi.advanceTimersByTime(HOUR);
    await fail(service, 50);
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'));
    await fail(service, 1);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('notices at a status read that the count dropped, and remembers it', async () => {
    const { service } = await boot();
    await fail(service, 51);
    vi.advanceTimersByTime(25 * HOUR);
    await expect(service.recent()).resolves.toBeUndefined();
    expect(JSON.parse([...saved.values()][0]!)).toEqual({ told: false, entries: [] });
  });

  it('keeps at most 500 failures', async () => {
    const { service } = await boot();
    await fail(service, 520);
    await expect(service.recent()).resolves.toMatchObject({ count: 500 });
    expect((JSON.parse([...saved.values()][0]!) as { entries: unknown[] }).entries).toHaveLength(500);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('loses neither of two failures at the same moment', async () => {
    const { service } = await boot();
    await Promise.all([service.record('ai'), service.record('other')]);
    await expect(service.recent()).resolves.toMatchObject({ count: 2, reason: 'other' });
  });

  it('does not send an alert twice when remembering it fails, and sends the next one', async () => {
    const { service } = await boot();
    await fail(service, 50);
    notify.mockImplementationOnce(() => {
      store.set.mockRejectedValueOnce(new Error('down'));
      return Promise.resolve();
    });
    await fail(service, 3);
    expect(notify).toHaveBeenCalledOnce();
    await expect(service.recent()).resolves.toMatchObject({ count: 53 });

    vi.advanceTimersByTime(25 * HOUR);
    await fail(service, 51);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  describe('24-hour outage', () => {
    const MINUTE = 60_000;
    type Reads = { service: RedditLookupFailuresService };
    type Kind = 'search' | 'thread';
    const failed = ({ service }: Reads, kind: Kind, id: string, failure: 'timeout' | 'server_error' = 'timeout') =>
      service.recordRead({ kind, id, failure });
    const answered = ({ service }: Reads, kind: Kind) => service.recordRead({ kind, id: 'fine' });
    /** One failed probe now and after each hour. */
    const outage = async (on: Reads, hours: number, kinds: Kind[] = ['search'], ids = ['a', 'b', 'c']) => {
      for (let hour = 0; hour <= hours; hour++) {
        if (hour) vi.advanceTimersByTime(HOUR);
        for (const kind of kinds) await failed(on, kind, ids[hour % ids.length]!);
      }
    };

    it('tells the admins once at 24 hours, not a minute before', async () => {
      const on = await boot();
      await outage(on, 23);
      vi.advanceTimersByTime(59 * MINUTE);
      await failed(on, 'search', 'a');
      expect(notify).not.toHaveBeenCalled();
      vi.advanceTimersByTime(MINUTE);
      await failed(on, 'search', 'b', 'server_error');
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        type: NotificationType.RedditLookupsFailing,
        title: 'Reddit reads have failed for 24 hours',
        message:
          'Searches are failing, so no new discussions are read. Latest: Reddit had a server error. 265 of 1000 paid Reddit reads used this month.',
        actionUrl: '/settings/fork/discovery',
        meta: { outage: 'searches', reason: 'server_error', reads: 265, cap: 1000 },
        scope: { kind: 'permission', permission: Permission.ManageAppSettings },
      });
      await outage(on, 48);
      expect(notify).toHaveBeenCalledOnce();
    });

    it.each([
      [['search'], 'searches'],
      [['thread'], 'discussions'],
      [['search', 'thread'], 'both'],
    ] as const)('says which part fails: %s', async (kinds, part) => {
      const on = await boot();
      for (let hour = 0; hour <= 24; hour++) {
        if (hour) vi.advanceTimersByTime(HOUR);
        for (const kind of ['search', 'thread'] as const) {
          if ((kinds as readonly Kind[]).includes(kind)) await failed(on, kind, 'abc'[hour % 3]!);
          else await answered(on, kind);
        }
      }
      expect(notify).toHaveBeenCalledOnce();
      expect(notify.mock.calls[0]![0]).toMatchObject({ meta: { outage: part } });
    });

    it('starts again after an answer of the same kind and tells about a second outage', async () => {
      const on = await boot();
      await outage(on, 20);
      await answered(on, 'search');
      await outage(on, 23);
      expect(notify).not.toHaveBeenCalled();
      await outage(on, 2);
      expect(notify).toHaveBeenCalledOnce();
      await answered(on, 'search');
      await outage(on, 23);
      expect(notify).toHaveBeenCalledOnce();
      await outage(on, 2);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('keeps the original start across a restart', async () => {
      const first = await boot();
      await outage(first, 12);
      await first.module.close();
      vi.advanceTimersByTime(HOUR);
      await outage(await boot(), 11);
      expect(notify).toHaveBeenCalledOnce();
    });

    it.each([[['a']], [['a', 'b']]])('never tells about fewer than three different reads: %s', async (ids) => {
      const on = await boot();
      await outage(on, 80, ['thread'], ids);
      expect(notify).not.toHaveBeenCalled();
      await failed(on, 'thread', 'c');
      await failed(on, 'thread', 'd');
      expect(notify).toHaveBeenCalledOnce();
      const [down] = [...saved.values()].map((value) => JSON.parse(value) as { kinds: { thread: { ids: string[] } } });
      expect(down!.kinds.thread.ids).toHaveLength(3);
    });

    it('counts from the first failure, also through the gaps that the daily limits of the books make', async () => {
      const on = await boot();
      await failed(on, 'search', 'a');
      vi.advanceTimersByTime(3 * HOUR);
      await failed(on, 'search', 'b');
      vi.advanceTimersByTime(20 * HOUR);
      await failed(on, 'search', 'c');
      expect(notify).not.toHaveBeenCalled();
      vi.advanceTimersByTime(HOUR);
      await failed(on, 'search', 'a');
      expect(notify).toHaveBeenCalledOnce();
    });

    it.each([
      [25 * HOUR, 1],
      [25 * HOUR + MINUTE, 0],
    ])('starts the clock again only after more than 25 hours without a failure: %i ms', async (gap, alerts) => {
      const on = await boot();
      await outage(on, 20);
      vi.advanceTimersByTime(gap);
      await failed(on, 'search', 'a');
      expect(notify).toHaveBeenCalledTimes(alerts);
      vi.advanceTimersByTime(HOUR);
      await outage(on, 23);
      expect(notify).toHaveBeenCalledOnce();
    });

    it('needs three different reads since the clock started again', async () => {
      const on = await boot();
      await outage(on, 20);
      vi.advanceTimersByTime(26 * HOUR);
      await outage(on, 30, ['search'], ['a', 'b']);
      expect(notify).not.toHaveBeenCalled();
    });

    it('does not name a part that has not failed for more than 25 hours', async () => {
      const on = await boot();
      await outage(on, 3, ['search', 'thread']);
      vi.advanceTimersByTime(HOUR);
      await answered(on, 'thread');
      await outage(on, 26, ['thread'], ['a', 'b']);
      await failed(on, 'thread', 'c');
      expect(notify.mock.calls[0]![0]).toMatchObject({ meta: { outage: 'discussions' } });
    });

    it('tells about a later search outage when the discussions of the first were never read again', async () => {
      const on = await boot();
      await outage(on, 24, ['search', 'thread']);
      vi.advanceTimersByTime(HOUR);
      await answered(on, 'search');
      vi.advanceTimersByTime(26 * HOUR);
      await outage(on, 24);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('tells about a later search outage also when the first ended less than 25 hours before', async () => {
      const on = await boot();
      await outage(on, 24, ['search', 'thread']);
      await outage(on, 24);
      await answered(on, 'search');
      vi.advanceTimersByTime(3 * HOUR);
      await outage(on, 24);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('sends no second alert when discussions still fail after a long outage in which only searches were tried', async () => {
      const on = await boot();
      await outage(on, 24, ['search', 'thread']);
      await outage(on, 30);
      await answered(on, 'search');
      await outage(on, 30, ['thread']);
      expect(notify).toHaveBeenCalledOnce();
    });

    it('starts the clock of one kind again while the other goes on failing', async () => {
      const on = await boot();
      for (const id of ['a', 'b', 'c']) await failed(on, 'thread', id);
      await outage(on, 26, ['search'], ['a', 'b']);
      await failed(on, 'thread', 'a');
      expect(notify).not.toHaveBeenCalled();
    });

    it('does not count the failures of a told outage again when the next one starts', async () => {
      const on = await boot();
      await outage(on, 24, ['search', 'thread']);
      await outage(on, 24);
      await fail(on.service, 60);
      await answered(on, 'search');
      vi.advanceTimersByTime(3 * HOUR);
      await failed(on, 'search', 'a');
      await fail(on.service, 1);
      expect(notify).toHaveBeenCalledOnce();
    });

    it('still counts many short failures with answers in between', async () => {
      const on = await boot();
      for (let index = 0; index < 51; index++) {
        await failed(on, 'search', 'a');
        await on.service.record('timeout');
        await answered(on, 'search');
        vi.advanceTimersByTime(MINUTE);
      }
      expect(notify).toHaveBeenCalledOnce();
    });

    it('tells about an outage that starts while many AI failures are reported', async () => {
      const on = await boot();
      await failed(on, 'search', 'a');
      for (let index = 0; index < 51; index++) await on.service.record('ai');
      expect(notify).toHaveBeenCalledOnce();
      await outage(on, 24);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('reports many failures again when a told outage has not been tried for more than 25 hours', async () => {
      const on = await boot();
      await outage(on, 24);
      vi.advanceTimersByTime(26 * HOUR);
      for (let index = 0; index < 51; index++) await on.service.record('ai');
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('counts a long wait that Reddit asked for', async () => {
      const on = await boot();
      for (const id of ['a', 'b', 'c']) await on.service.recordRead({ kind: 'search', id, failure: 'rate_limit' });
      vi.advanceTimersByTime(24 * HOUR + MINUTE);
      await failed(on, 'search', 'a');
      expect(notify).toHaveBeenCalledOnce();
    });

    it('sends no second alert when one of two parts recovers or the other fails later', async () => {
      const on = await boot();
      await outage(on, 24, ['search', 'thread']);
      expect(notify).toHaveBeenCalledOnce();
      await answered(on, 'search');
      await outage(on, 30, ['thread']);
      await outage(on, 30, ['search', 'thread']);
      expect(notify).toHaveBeenCalledOnce();
      await answered(on, 'search');
      await answered(on, 'thread');
      await outage(on, 25, ['thread']);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('sends only one of the two alerts for one outage, the count first', async () => {
      const on = await boot();
      await outage(on, 5);
      await fail(on.service, 51);
      await outage(on, 30);
      expect(notify).toHaveBeenCalledOnce();
      expect(notify.mock.calls[0]![0]).toMatchObject({ meta: { count: 51 } });
    });

    it('sends only one of the two alerts for one outage, the outage first, also just after it ends', async () => {
      const on = await boot();
      await outage(on, 24);
      await fail(on.service, 60);
      await answered(on, 'search');
      vi.advanceTimersByTime(MINUTE);
      await fail(on.service, 50);
      expect(notify).toHaveBeenCalledOnce();
      await fail(on.service, 1);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('is not held back by a count alert from before the outage', async () => {
      const on = await boot();
      await fail(on.service, 51);
      await outage(on, 24);
      expect(notify).toHaveBeenCalledTimes(2);
    });

    it('writes nothing for an answer unless that kind is down', async () => {
      const on = await boot();
      await answered(on, 'search');
      await failed(on, 'thread', 'a');
      store.set.mockClear();
      await answered(on, 'search');
      expect(store.set).not.toHaveBeenCalled();
      await answered(on, 'thread');
      expect(store.set).toHaveBeenCalledOnce();
    });

    it('does not repeat the alert when remembering it fails', async () => {
      const on = await boot();
      await outage(on, 23);
      notify.mockImplementationOnce(() => {
        store.set.mockRejectedValueOnce(new Error('down'));
        return Promise.resolve();
      });
      vi.advanceTimersByTime(HOUR);
      await outage(on, 3);
      expect(notify).toHaveBeenCalledOnce();
    });

    it('listens to each read and stops on shutdown', async () => {
      const on = await boot();
      on.reviews.onRead?.({ kind: 'search', id: 'a', failure: 'timeout' });
      await on.service.recent();
      expect(saved.size).toBe(1);
      await on.module.close();
      expect(on.reviews.onRead).toBeUndefined();
    });
  });

  it('tries again at the next failure when sending fails, and never throws', async () => {
    const { service } = await boot();
    notify.mockRejectedValueOnce(new Error('unavailable'));
    await fail(service, 51);
    await fail(service, 2);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('swallows a failing store without overwriting what is kept', async () => {
    const { service } = await boot();
    await fail(service, 3);
    store.set.mockClear();
    store.get.mockRejectedValueOnce(new Error('down'));
    await expect(service.record('timeout')).resolves.toBeUndefined();
    expect(store.set).not.toHaveBeenCalled();
    store.get.mockRejectedValueOnce(new Error('down'));
    await expect(service.recent()).resolves.toBeUndefined();
    store.set.mockRejectedValueOnce(new Error('down'));
    await expect(service.record('timeout')).resolves.toBeUndefined();
    await expect(service.recent()).resolves.toMatchObject({ count: 3 });
  });
});
