import type { DiscoverItem, DiscoverSection } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { cacheTtlMs, isKeptCacheKind, MemoryDiscoverCache } from './discover-cache';
import { DAY_MS } from './discover.constants';
import { dismissalFilter } from './pipeline/dismissed-work';
import { TodaysPickService } from './todays-pick';

const user = { id: 42 } as RequestUser;
const section = (kind: DiscoverSection['kind'], ...keys: string[]): DiscoverSection => ({
  id: kind,
  kind,
  title: kind,
  items: keys.map((workKey) => ({ workKey, title: workKey, authors: ['Author'] }) as DiscoverItem),
});

describe('TodaysPickService', () => {
  it('uses the local day, chooses the same rotated item on concurrent reads and scopes the cache to each reader', async () => {
    const cache = new MemoryDiscoverCache();
    const service = new TodaysPickService(cache);
    const refresh = vi.fn();
    const now = new Date(2026, 11, 20, 23, 30);
    const pick = (reader: RequestUser, key: string) =>
      service.pick(reader, [section('lighter', 'lighter'), section('for_you', key)], now, dismissalFilter([]), refresh);
    const [a, b] = await Promise.all([pick(user, 'rotated-first'), pick(user, 'rotated-first')]);
    expect(a).toMatchObject({ day: '2026-12-20', sectionId: 'for_you', item: { workKey: 'rotated-first' } });
    expect(b).toEqual(a);
    expect(await pick({ ...user, id: 43 }, 'second-reader')).toMatchObject({ item: { workKey: 'second-reader' } });
    expect(await cache.get('todays-pick', 'reader', String(user.id))).toEqual(a);
    expect(isKeptCacheKind('todays-pick')).toBe(true);
    expect(cacheTtlMs('todays-pick', a)).toBe(3 * DAY_MS);
  });

  it('never falls back to a book outside the reader’s tastes, nor to a next volume while picks are made by taste', async () => {
    const service = new TodaysPickService(new MemoryDiscoverCache());
    const id = (section: DiscoverSection, id: string) => ({ ...section, id });
    const outside = id(section('genre', 'far'), 'outside-usual');
    const pick = (reader: number, ...sections: DiscoverSection[]) =>
      service.pick({ ...user, id: reader }, sections, new Date(), dismissalFilter([]), vi.fn()).then((today) => today?.item.workKey);
    expect(await pick(1, outside)).toBeUndefined();
    expect(await pick(2, outside, section('series', 'next'))).toBeUndefined();
    expect(await pick(3, outside, id(section('genre', 'fits'), 'taste:1'))).toBe('fits');
    expect(await pick(4, section('series', 'next'))).toBe('next');
  });

  it('leaves the daily pick empty when there are only list and award rows', async () => {
    const cache = new MemoryDiscoverCache();
    const read = vi.spyOn(cache, 'get');
    const service = new TodaysPickService(cache);
    expect(await service.pick(user, [section('list', 'book'), section('award', 'winner')], new Date(), dismissalFilter([]), vi.fn())).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});
