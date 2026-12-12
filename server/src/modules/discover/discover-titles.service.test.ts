import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryDiscoverCache } from './discover-cache';
import { DiscoverTitlesService } from './discover-titles.service';
import type { Seed } from './pipeline/seed-selection';
import type { DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

const ASIN = 'B003P2WO5E';
const DOMAIN = 'co.uk';
const seed: Seed = { title: 'The Way of Kings', authors: ['Brandon Sanderson'], seriesName: null, audibleId: ASIN, rank: 0 };
const book: DiscoverTitle = {
  asin: ASIN,
  title: seed.title,
  authors: seed.authors,
  subtitle: null,
  language: 'english',
  series: [],
  coverUrl: null,
  year: null,
  description: null,
  adult: false,
  deliveryType: null,
  ratingCount: 0,
};

describe('DiscoverTitlesService', () => {
  const client = {
    products: vi.fn<() => Promise<DiscoverTitle[]>>(),
    search: vi.fn<() => Promise<DiscoverTitle[]>>(),
    similar: vi.fn<() => Promise<DiscoverTitle[]>>(),
    seriesBooks: vi.fn<() => Promise<{ asin: string; sequence: string }[]>>(),
  };
  let cache: MemoryDiscoverCache;
  let service: DiscoverTitlesService;

  beforeEach(() => {
    vi.resetAllMocks();
    cache = new MemoryDiscoverCache();
    service = new DiscoverTitlesService(client, cache);
  });

  afterEach(() => vi.useRealTimers());

  it('uses the stored Audible ID when it resolves to the same work', async () => {
    client.products.mockResolvedValueOnce([book]);
    expect(await service.matchSeed(seed, DOMAIN)).toBe(book);
    expect(client.products).toHaveBeenCalledWith([ASIN], DOMAIN);
    expect(client.search).not.toHaveBeenCalled();
  });

  it('searches by title and author when the stored ID finds nothing', async () => {
    client.products.mockResolvedValueOnce([]);
    client.search.mockResolvedValueOnce([book]);
    expect(await service.matchSeed(seed, DOMAIN)).toBe(book);
    expect(client.search).toHaveBeenCalledWith(seed.title, seed.authors[0], DOMAIN);
  });

  it('skips an unusable stored ID and caches a genuine no-match result', async () => {
    client.search.mockResolvedValueOnce([{ ...book, authors: ['Different Author'] }]);
    const invalidSeed = { ...seed, audibleId: 'not/valid' };
    expect(await service.matchSeed(invalidSeed, DOMAIN)).toBeNull();
    expect(await service.matchSeed(invalidSeed, DOMAIN)).toBeNull();
    expect(client.products).not.toHaveBeenCalled();
    expect(client.search).toHaveBeenCalledTimes(1);
  });

  it('falls back to search if the ID resolves to a different work', async () => {
    client.products.mockResolvedValueOnce([{ ...book, title: 'Different Book' }]);
    client.search.mockResolvedValueOnce([book]);
    expect(await service.matchSeed(seed, DOMAIN)).toBe(book);
  });

  it('skips an excluded stored edition and takes the most rated proper match, breaking ties by search order', async () => {
    const excluded = { ...book, title: `${book.title} (Dramatized Adaptation)`, ratingCount: 1000 };
    const best = { ...book, asin: 'B003P2WO5G', ratingCount: 20 };
    client.products.mockResolvedValueOnce([excluded]);
    client.search.mockResolvedValueOnce([
      excluded,
      book,
      best,
      { ...best, asin: 'B003P2WO5H' },
      { ...book, title: 'Different Book', ratingCount: 2000 },
    ]);

    expect(await service.matchSeed(seed, DOMAIN)).toBe(best);
  });

  it('returns no match when search only finds excluded editions', async () => {
    client.search.mockResolvedValueOnce([{ ...book, title: `${book.title} (1 of 2)` }]);
    expect(await service.matchSeed({ ...seed, audibleId: null }, DOMAIN)).toBeNull();
  });

  it('finds the proper audiobook when The Final Empire exists only as a dramatized file', async () => {
    const proper = { ...book, title: 'The Final Empire', asin: 'B003P2WO5G' };
    const dramatized = { ...book, title: 'The Final Empire (1 of 3) [Dramatized Adaptation]' };
    client.products.mockResolvedValueOnce([dramatized]);
    client.search.mockResolvedValueOnce([proper]);

    expect(await service.matchSeed({ ...seed, title: dramatized.title }, DOMAIN)).toBe(proper);
    expect(client.search).toHaveBeenCalledWith(proper.title, seed.authors[0], DOMAIN);
  });

  it('does not call twice for a cached empty list and expires it after 14 days', async () => {
    vi.useFakeTimers();
    client.similar.mockResolvedValue([]);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual([]);
    await vi.advanceTimersByTimeAsync(14 * 24 * 60 * 60 * 1000 - 1);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual([]);
    expect(client.similar).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual([]);
    expect(client.similar).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed similar lookup as an empty list', async () => {
    const error = new DiscoverSourceError('Bad lookup', 'lookup');
    client.similar.mockRejectedValueOnce(error).mockResolvedValueOnce([book]);
    await expect(service.similarTo(ASIN, DOMAIN)).rejects.toBe(error);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual([book]);
    expect(client.similar).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed seed lookup as a miss', async () => {
    const error = new DiscoverSourceError('Bad lookup', 'lookup');
    client.products.mockRejectedValueOnce(error).mockResolvedValueOnce([book]);
    await expect(service.matchSeed(seed, DOMAIN)).rejects.toBe(error);
    await expect(service.matchSeed(seed, DOMAIN)).resolves.toBe(book);
    expect(client.search).not.toHaveBeenCalled();
  });

  it('retries the whole series lookup when fetching book one fails', async () => {
    const error = new DiscoverSourceError('Bad lookup', 'lookup');
    client.seriesBooks.mockResolvedValue([{ asin: ASIN, sequence: '1' }]);
    client.products.mockRejectedValueOnce(error).mockResolvedValueOnce([book]);
    await expect(service.firstInSeries(ASIN, DOMAIN)).rejects.toBe(error);
    await expect(service.firstInSeries(ASIN, DOMAIN)).resolves.toEqual([book]);
    expect(client.seriesBooks).toHaveBeenCalledTimes(2);
  });

  it('keeps no user detail in cache keys and folds title and author variants', async () => {
    const set = vi.spyOn(cache, 'set');
    client.products.mockResolvedValueOnce([book]);
    client.similar.mockResolvedValueOnce([]);
    await service.matchSeed(seed, DOMAIN);
    await service.matchSeed({ ...seed, title: 'THE WAY OF KINGS', authors: ['Brandon Sanderson.'], rank: 7 }, DOMAIN);
    await service.similarTo(' b003p2wo5e ', DOMAIN);

    expect(set.mock.calls.map(([kind, domain, key]) => [kind, domain, key])).toEqual([
      ['match', DOMAIN, expect.stringMatching(/^[a-f0-9]{64}$/)],
      ['similar', DOMAIN, ASIN],
    ]);
    expect(client.products).toHaveBeenCalledTimes(1);
  });

  it('caches all exact sequence 1 products by series and domain', async () => {
    const otherBook = { ...book, asin: 'B003P2WO5G' };
    client.seriesBooks.mockResolvedValue([
      { asin: ASIN, sequence: '1' },
      { asin: 'B003P2WO5F', sequence: '1.0' },
      { asin: otherBook.asin, sequence: '1' },
    ]);
    client.products.mockResolvedValue([book, otherBook]);
    const seriesAsin = 'B006K1Q7DO';

    expect(await service.firstInSeries(seriesAsin, DOMAIN)).toEqual([book, otherBook]);
    expect(await service.firstInSeries(seriesAsin, DOMAIN)).toEqual([book, otherBook]);
    expect(await cache.get('series', DOMAIN, seriesAsin)).toEqual([book, otherBook]);
    expect(client.seriesBooks).toHaveBeenCalledTimes(1);
    expect(client.products).toHaveBeenCalledExactlyOnceWith([ASIN, otherBook.asin], DOMAIN);
  });
});
