import { DEFAULT_DISCOVERY_CONFIG, EMPTY_CONTENT_FILTER_RULES, MetadataProviderKey, type MetadataCandidate } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import type { Seed } from '../../discover/discover-ranking';
import type { DiscoveryLookup } from '../../metadata-fetch/discovery-source';
import { MemoryDiscoverCache } from '../discover-cache';
import { MAX_PICKS_PER_SECTION } from '../discover.constants';
import type { DiscoverOwnershipService } from '../discover-ownership.service';
import { ComingSoonService } from './coming-soon.service';

const user = { id: 42, contentFilters: EMPTY_CONTENT_FILTER_RULES } as RequestUser;
const now = new Date('2026-12-26T10:00:00Z');
const authors = ['An Author', 'Second Author', 'Third Author'];

const seed = (author: string): Seed => ({
  bookId: 12,
  libraryId: 3,
  title: 'A finished book',
  author,
  asin: null,
  goodreadsId: null,
  series: null,
  language: 'en',
  groupId: null,
  kind: 'finished',
});

function candidate(title: string, publishedDate: string, authorsForBook = [authors[0]]): MetadataCandidate {
  return { provider: MetadataProviderKey.AUDIBLE, providerId: 'B012345678', title, authors: authorsForBook, publishedDate, language: 'en' };
}

function setup(enabled = true, seeds = authors.slice(0, 1)) {
  const config = {
    ...DEFAULT_DISCOVERY_CONFIG,
    enabled: true,
    audible: { ...DEFAULT_DISCOVERY_CONFIG.audible, enabled, domain: 'audible.co.uk' as const },
  };
  const settings = { getDiscoveryConfig: vi.fn().mockResolvedValue(config) };
  const reading = { releaseSeeds: vi.fn().mockResolvedValue(seeds.map(seed)) };
  const audible = {
    enabledIn: (value: typeof config) => value.enabled && value.audible.enabled,
    releases: vi.fn<() => Promise<DiscoveryLookup>>().mockResolvedValue([]),
    concurrency: 2,
  };
  const cache = new MemoryDiscoverCache();
  const ownership = {
    visibleWorks: vi
      .fn<DiscoverOwnershipService['visibleWorks']>()
      .mockImplementation((works) => Promise.resolve(works.filter(({ title }) => title === 'Owned'))),
    isRestricted: () => false,
  };
  const monitored = {
    watchedAudiobooks: vi.fn((_user: RequestUser, works: readonly { title: string }[]) =>
      Promise.resolve(new Set(works.flatMap(({ title }, index) => (title === 'Watched' ? [index] : [])))),
    ),
  };
  const service = new ComingSoonService(
    settings,
    { findAccessibleLibraryIds: vi.fn().mockResolvedValue([3]) },
    reading,
    audible,
    cache,
    ownership,
    monitored,
  );
  return { service, audible, cache, reading, monitored };
}

describe('Coming soon', () => {
  it('filters owned, hidden, muted and watched books and returns upcoming books first', async () => {
    const { service, cache, monitored, audible } = setup();
    await cache.set('audible-releases', 'co.uk', 'an author', [
      candidate('Later', '2027-02-08'),
      candidate('Owned', '2027-01-05'),
      candidate('Watched', '2027-01-04'),
      candidate('Hidden', '2027-01-03'),
      candidate('Muted', '2027-01-02', [...authors.slice(0, 2)]),
      candidate('Sooner', '2027-01-01'),
      candidate('Recent', '2026-12-15'),
      candidate('Old', '2025-12-31'),
      candidate('Wrong author', '2027-01-01', ['A Narrator']),
    ]);
    const section = await service.section(user, now, ({ title, authors }) => title === 'Hidden' || authors.includes('Second Author'));
    expect(section?.kind).toBe('coming_soon');
    expect(section?.items.map(({ title, releaseDate }) => [title, releaseDate])).toEqual([
      ['Sooner', '2027-01-01'],
      ['Later', '2027-02-08'],
      ['Recent', '2026-12-15'],
    ]);
    expect(monitored.watchedAudiobooks).toHaveBeenCalledOnce();
    expect(audible.releases).not.toHaveBeenCalled();
  });

  it.each([8, MAX_PICKS_PER_SECTION])('orders three upcoming releases ahead of %i recent releases before cutting the row', async (recentCount) => {
    const { service, cache } = setup();
    const recentDates = Array.from({ length: recentCount }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}`);
    await cache.set('audible-releases', 'co.uk', 'an author', [
      ...recentDates.map((date) => candidate(`Recent release ${date}`, date)),
      candidate('Third upcoming release', '2027-01-03'),
      candidate('First upcoming release', '2027-01-01'),
      candidate('Second upcoming release', '2027-01-02'),
    ]);
    const section = await service.section(user, now, () => false);
    expect(section?.items.map(({ releaseDate }) => releaseDate)).toEqual([
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      ...recentDates.reverse().slice(0, MAX_PICKS_PER_SECTION - 3),
    ]);
  });

  it('returns no section and schedules nothing when Audible is disabled', async () => {
    const { service, audible, reading } = setup(false);
    await expect(service.section(user, now, () => false)).resolves.toBeUndefined();
    expect(reading.releaseSeeds).not.toHaveBeenCalled();
    expect(audible.releases).not.toHaveBeenCalled();
  });

  it('returns from cold reads while two Audible calls are pending and shares the refresh between requests', async () => {
    const { service, audible, cache } = setup(true, authors);
    const pending = Promise.withResolvers<DiscoveryLookup>();
    audible.releases.mockReturnValueOnce(pending.promise).mockReturnValueOnce(pending.promise);
    await expect(service.section(user, now, () => false)).resolves.toBeUndefined();
    await expect(service.section(user, now, () => false)).resolves.toBeUndefined();
    expect(audible.releases).toHaveBeenCalledTimes(2);
    pending.resolve([candidate('Sooner', '2027-01-01')]);
    await vi.waitFor(() => expect(audible.releases).toHaveBeenCalledTimes(3));
    await expect(cache.get('audible-releases', 'co.uk', 'an author')).resolves.toEqual([candidate('Sooner', '2027-01-01')]);
    expect((await service.section(user, now, () => false))?.items[0].title).toBe('Sooner');
  });
});
