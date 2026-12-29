import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  AchievementEventsService,
} from '../achievement/achievement-events.service';
import type { BuildResult, DiscoverBuilderService } from './discover-builder.service';
import { DiscoverRefreshService } from './discover-refresh.service';
import type { DiscoverReadingRepository } from './discover-reading.repository';
import type { DiscoverStoreRepository } from './discover-store.repository';
import { DISCOVER_READER_TITLE_TTL_MS } from './discover.constants';
import { DiscoverSourceError } from './providers/discover-source';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = new Date('2026-12-12T12:00:00Z');
const result = { state: 'needs_seeds' } satisfies BuildResult;

function setup(nodeEnv = 'production') {
  const due = new Map<number, Date | null>([[1, null]]);
  const views = new Map<number, Date>([[1, now]]);
  const store = {
    getState: vi.fn<DiscoverStoreRepository['getState']>(),
    saveReorderedSections: vi.fn<DiscoverStoreRepository['saveReorderedSections']>().mockResolvedValue(undefined),
    markDue: vi.fn<DiscoverStoreRepository['markDue']>().mockImplementation((id, date) => {
      const current = due.get(id);
      if (current === null || (current && date < current)) due.set(id, date);
      return Promise.resolve();
    }),
    takeDue: vi.fn<DiscoverStoreRepository['takeDue']>().mockImplementation((date, limit) => {
      const ids = [...due]
        .filter(([, at]) => at && at <= date)
        .slice(0, limit)
        .map(([id]) => id);
      for (const id of ids) due.set(id, new Date(date.getTime() + HOUR));
      return Promise.resolve(ids);
    }),
    clearDue: vi.fn<(id: number, cutoff: Date) => Promise<void>>().mockImplementation((id) => {
      due.set(id, null);
      return Promise.resolve();
    }),
    recordFailure: vi.fn<DiscoverStoreRepository['recordFailure']>().mockResolvedValue(undefined),
    deferDue: vi.fn<(ids: number[], at: Date) => Promise<void>>().mockResolvedValue(undefined),
    saveBuild: vi.fn<DiscoverStoreRepository['saveBuild']>().mockResolvedValue(undefined),
    purgeCache: vi.fn<DiscoverStoreRepository['purgeCache']>().mockResolvedValue(undefined),
    dismissals: vi.fn<DiscoverStoreRepository['dismissals']>().mockResolvedValue([]),
    likes: vi.fn<DiscoverStoreRepository['likes']>().mockResolvedValue([]),
  };
  const reading = {
    hasRecentActivity: vi.fn<(id: number, cutoff: Date) => Promise<boolean>>().mockImplementation((id, cutoff) => {
      const view = views.get(id);
      return Promise.resolve(!!view && view >= cutoff);
    }),
  };
  const builder = {
    build: vi.fn<DiscoverBuilderService['build']>().mockResolvedValue(result),
    reorderSaved: vi.fn<DiscoverBuilderService['reorderSaved']>(),
  };
  const events = new AchievementEventsService();
  const service = new DiscoverRefreshService(
    events,
    store as unknown as DiscoverStoreRepository,
    reading as unknown as DiscoverReadingRepository,
    builder as unknown as DiscoverBuilderService,
    { nodeEnv },
  );
  service.onModuleInit();
  return { service, store, builder, events, views, due };
}

describe('DiscoverRefreshService', () => {
  beforeEach(() => vi.useFakeTimers({ now }));
  afterEach(() => vi.useRealTimers());

  it('coalesces ten quick changes into one rebuild and saves the build with its start and end times', async () => {
    const { events, service, store, builder } = setup();
    builder.build.mockImplementation(() => {
      vi.advanceTimersByTime(5_000);
      return Promise.resolve(result);
    });
    for (let i = 0; i < 10; i++) events.emit(i % 2 ? ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED : ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 1 });
    await service.tick();
    vi.advanceTimersByTime(2 * MINUTE);
    await service.tick();
    await service.tick();
    expect(builder.build).toHaveBeenCalledExactlyOnceWith(1, [], undefined, new Date(now.getTime() + 2 * MINUTE), []);
    expect(store.saveBuild).toHaveBeenCalledExactlyOnceWith(
      1,
      result,
      new Date(now.getTime() + 2 * MINUTE),
      new Date(now.getTime() + 2 * MINUTE + 5_000),
    );
    service.onModuleDestroy();
    expect(events.listenerCount(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED)).toBe(0);
    expect(events.listenerCount(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED)).toBe(0);
  });

  it('coalesces saved quarter crossings into one saved-data reorder and ignores other page turns', async () => {
    const { events, service, store, builder } = setup();
    const sections = [{ id: 'taste:x', kind: 'genre', title: 'Soft voices', items: [] }] as const;
    const changed = [{ ...sections[0], items: [] }];
    store.getState.mockResolvedValue({ state: 'ready', generatedAt: now, sections } as never);
    builder.reorderSaved.mockResolvedValue(changed);
    const saved = (bookId: number, previousProgress: number, progress: number) =>
      events.emit(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, { userId: 1, bookId, previousProgress, progress, source: 'web_reader' });

    saved(10, 21, 25);
    saved(12, 45, 46);
    await service.tick();
    expect(store.getState).not.toHaveBeenCalled();
    saved(10, 25, 26);
    saved(10, 26, 28);
    saved(10, 28, 24);
    saved(10, 24, 26);
    saved(11, 22, 29);
    expect(store.markDue).not.toHaveBeenCalled();
    expect(store.getState).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2 * MINUTE);
    await service.tick();
    await service.tick();
    expect(builder.reorderSaved).toHaveBeenCalledExactlyOnceWith(
      1,
      sections,
      [],
      new Date(now.getTime() + 2 * MINUTE),
      new Map([
        [10, now],
        [11, now],
      ]),
    );
    expect(store.saveReorderedSections).toHaveBeenCalledExactlyOnceWith(1, now, changed);
    expect(builder.build).not.toHaveBeenCalled();
    expect(store.saveBuild).not.toHaveBeenCalled();
  });

  it('ignores a user who never opened Discover', async () => {
    const { events, service, store, builder } = setup();
    events.emit(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 2 });
    expect(store.markDue).toHaveBeenCalledWith(2, new Date(now.getTime() + 2 * MINUTE));
    vi.advanceTimersByTime(2 * MINUTE);
    await service.tick();
    expect(builder.build).not.toHaveBeenCalled();
  });

  it('passes both fresh and older dismissals to the builder', async () => {
    const { service, store, builder, due } = setup();
    const dismissals = [
      { workKey: 'work-one', title: 'A book', authors: ['An Author'], createdAt: now },
      { workKey: 'work-two', title: 'Old dismissal', authors: ['Another Author'], createdAt: new Date(now.getTime() - 2 * DAY) },
    ];
    store.dismissals.mockResolvedValue(dismissals);
    due.set(1, now);

    await service.tick();

    expect(store.dismissals).toHaveBeenCalledExactlyOnceWith(1);
    expect(builder.build).toHaveBeenCalledExactlyOnceWith(1, dismissals, undefined, now, []);
  });

  it('passes every like to the builder', async () => {
    const { service, store, builder, due } = setup();
    const likes = [{ workKey: 'work-two', title: 'Liked', authors: ['An Author'], seriesName: null, audibleId: 'B000000001', createdAt: now }];
    store.likes.mockResolvedValue(likes);
    due.set(1, now);

    await service.tick();

    expect(store.likes).toHaveBeenCalledExactlyOnceWith(1);
    expect(builder.build).toHaveBeenCalledExactlyOnceWith(1, [], undefined, now, likes);
  });

  it('never overlaps itself and claims at most five users', async () => {
    const { service, store, builder, due } = setup();
    let completeBuild!: (result: BuildResult) => void;
    const build = new Promise<BuildResult>((resolve) => {
      completeBuild = resolve;
    });
    due.set(1, now);
    builder.build.mockReturnValueOnce(build);
    const run = service.tick();
    await service.tick();
    completeBuild(result);
    await run;
    expect(store.takeDue).toHaveBeenCalledExactlyOnceWith(now, 5);
    expect(builder.build).toHaveBeenCalledTimes(1);
  });

  it('stops on a source-wide failure and retries the remaining users five minutes before the failed user', async () => {
    const { service, store, builder } = setup();
    store.takeDue.mockResolvedValue([1, 2, 3]);
    builder.build.mockImplementationOnce(() => {
      vi.advanceTimersByTime(10_000);
      return Promise.reject(new DiscoverSourceError('Unavailable', 'source'));
    });
    await service.tick();
    const failedAt = new Date(now.getTime() + 10_000);
    const retryAt = new Date(failedAt.getTime() + HOUR);
    expect(builder.build).toHaveBeenCalledTimes(1);
    expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith(1, new Date(retryAt.getTime() + 5 * MINUTE), failedAt);
    expect(store.deferDue).toHaveBeenCalledExactlyOnceWith([2, 3], retryAt);
    expect(store.saveBuild).not.toHaveBeenCalled();
  });

  it('clears the due time of a user inactive for 31 days', async () => {
    const { service, store, builder, views, due } = setup();
    due.set(1, now);
    views.set(1, new Date(now.getTime() - 31 * DAY));
    await service.tick();
    expect(store.clearDue).toHaveBeenCalledExactlyOnceWith(1, new Date(now.getTime() - 30 * DAY));
    expect(due.get(1)).toBeNull();
    expect(builder.build).not.toHaveBeenCalled();
  });

  it('records an unexpected error and goes on to the next user', async () => {
    const { service, store, builder, views } = setup();
    views.set(2, now);
    store.takeDue.mockResolvedValue([1, 2]);
    builder.build.mockRejectedValueOnce(new Error('Unexpected'));
    await service.tick();
    expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith(1, new Date(now.getTime() + HOUR), now);
    expect(store.saveBuild).toHaveBeenCalledExactlyOnceWith(2, result, now, now);
    expect(store.deferDue).not.toHaveBeenCalled();
  });

  it('logs a failed purge and a failed schedule under names of their own', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { events, service, store } = setup();
      store.markDue.mockRejectedValueOnce(new Error('Database unavailable'));
      events.emit(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 1 });
      await vi.advanceTimersByTimeAsync(0);
      store.purgeCache.mockRejectedValueOnce(new Error('Database unavailable'));
      await service.purgeCache();
      expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
        '[discover.schedule] [fail] userId=1 durationMs=0 errorClass=Error error="Database unavailable" - Could not schedule picks',
        '[discover.cache_purge] [fail] durationMs=0 errorClass=Error error="Database unavailable" - Could not purge the provider cache',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('purges at the longest cache TTL and skips both scheduled jobs in test mode', async () => {
    const normal = setup();
    await normal.service.purgeCache();
    expect(normal.store.purgeCache).toHaveBeenCalledExactlyOnceWith(new Date(now.getTime() - DISCOVER_READER_TITLE_TTL_MS));
    const test = setup('test');
    await test.service.tick();
    await test.service.purgeCache();
    expect(test.store.takeDue).not.toHaveBeenCalled();
    expect(test.store.purgeCache).not.toHaveBeenCalled();
    await test.service.refreshDue();
    expect(test.store.takeDue).toHaveBeenCalledExactlyOnceWith(now, 5);
  });
});
