import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DAY_MS } from '../discover.constants';
import { memoryCache, tasteSettings } from '../tastes/testing';
import { ENOUGH_READY, OWN_BOOK_COUNTS, ReadyBuildsService } from './ready-builds.service';

const NOW = new Date('2026-12-28T12:00:00Z').getTime();

describe('ReadyBuildsService', () => {
  const { cache } = memoryCache();
  const requestBuild = vi.fn(() => Promise.resolve(true));
  Object.assign(cache, { requestBuild });
  const settings = tasteSettings(cache);
  const get = vi.spyOn(settings, 'get');
  let builds: ReadyBuildsService;

  beforeEach(async () => {
    requestBuild.mockClear();
    get.mockResolvedValue({ enabled: true } as never);
    for (const reader of ['7', '8']) await cache.set('feel', 'ready-books', reader, { count: 0, askedAt: null });
    builds = new ReadyBuildsService(cache, settings);
  });

  it('asks once enough became ready, counted over passes and a restart', async () => {
    expect(await builds.add([7], new Map(), ENOUGH_READY - 1, NOW)).toBe(0);
    expect(await new ReadyBuildsService(cache, settings).add([7], new Map(), 1, NOW)).toBe(1);
    expect(requestBuild).toHaveBeenCalledExactlyOnceWith(7, new Date(NOW));
  });

  it('asks at most once a day, and then for what became ready meanwhile', async () => {
    await builds.add([7], new Map(), ENOUGH_READY, NOW);
    expect(await builds.add([7], new Map(), ENOUGH_READY, NOW + DAY_MS - 1)).toBe(0);
    expect(await builds.add([7], new Map(), 0, NOW + DAY_MS)).toBe(1);
  });

  it('keeps the count while a build cannot be asked for, and asks once it can', async () => {
    requestBuild.mockResolvedValueOnce(false);
    expect(await builds.add([7], new Map(), ENOUGH_READY, NOW)).toBe(0);
    expect(await builds.add([7], new Map(), 0, NOW + 1)).toBe(1);
  });

  it('counts a reader’s own book for more, and for that reader alone', async () => {
    await builds.add([7, 8], new Map([[8, ENOUGH_READY / OWN_BOOK_COUNTS]]), 0, NOW);
    expect(requestBuild).toHaveBeenCalledExactlyOnceWith(8, new Date(NOW));
  });

  it('asks for nothing while pages are not built by taste', async () => {
    get.mockResolvedValue({ enabled: false } as never);
    expect(await builds.add([7], new Map(), ENOUGH_READY, NOW)).toBe(0);
  });
});
