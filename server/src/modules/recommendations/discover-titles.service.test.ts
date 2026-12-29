import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryDiscoverCache } from './discover-cache';
import { DiscoverTitlesService } from './discover-titles.service';
import type { Seed } from './pipeline/seed-selection';
import type { DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

const ASIN = 'B003P2WO5E';
const DOMAIN = 'co.uk';
const DAY = 24 * 60 * 60 * 1000;
const seed: Seed = {
  title: 'The Way of Kings',
  authors: ['Brandon Sanderson'],
  seriesName: null,
  audibleId: ASIN,
  rank: 0,
  unit: 0,
  weight: 1,
  lukewarm: false,
};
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
  rating: null,
  genres: [],
};

describe('DiscoverTitlesService', () => {
  const client = {
    products: vi.fn<(asins: string[], domain: string) => Promise<DiscoverTitle[]>>(),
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

  it('asks for more search results only while the new engine is on', async () => {
    client.search.mockResolvedValue([]);
    await service.matchTitle({ ...seed, audibleId: null }, DOMAIN);
    expect(client.search.mock.calls[0]).toHaveLength(3);
    await new DiscoverTitlesService(client, new MemoryDiscoverCache(), () => Promise.resolve(true)).matchTitle({ ...seed, audibleId: null }, DOMAIN);
    expect(client.search).toHaveBeenLastCalledWith(seed.title, seed.authors[0], DOMAIN, undefined, 20);
  });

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

  it('matches a series name with a shared author even when its first book has another title', async () => {
    const work = { title: 'Warformed: Stormweaver', authors: ["Bryce O'Connor", 'Luke Chmilenko'], audibleId: null };
    const first = {
      ...book,
      title: 'Iron Prince',
      authors: ['Bryce O’Connor'],
      series: [{ asin: 'B000000001', name: 'Warformed: Stormweaver', index: '1' }],
    };
    client.search.mockResolvedValue([first, { ...first, authors: ['Other author'], ratingCount: 1000 }]);
    expect(await service.matchSeries(work, DOMAIN)).toBe(first);
    expect(await service.matchSeries(work, DOMAIN)).toBe(first);
    expect(await service.matchTitle(work, DOMAIN)).toBeNull();
    expect(client.search).toHaveBeenCalledTimes(2);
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

  it.each([
    ['an empty list', 1, []],
    ['a list with books', 14, [book]],
  ])('does not call twice for %s and expires it after %i days', async (_name, days, answer) => {
    vi.useFakeTimers();
    client.similar.mockResolvedValue(answer);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual(answer);
    await vi.advanceTimersByTimeAsync(days * DAY - 1);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual(answer);
    expect(client.similar).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.similarTo(ASIN, DOMAIN)).toEqual(answer);
    expect(client.similar).toHaveBeenCalledTimes(2);
  });

  it('looks for a missing match again after a day and for a missing first book after 14', async () => {
    vi.useFakeTimers();
    client.search.mockResolvedValue([]);
    client.seriesBooks.mockResolvedValue([]);
    const unidentified = { ...seed, audibleId: null };
    const ask = async () => {
      await service.matchSeed(unidentified, DOMAIN);
      await service.firstInSeries(ASIN, DOMAIN);
    };
    await ask();
    await vi.advanceTimersByTimeAsync(DAY);
    await ask();
    expect(client.search).toHaveBeenCalledTimes(2);
    expect(client.seriesBooks).toHaveBeenCalledTimes(1);
  });

  it('drops a cached miss once the book gets an Audible ID or a corrected one', async () => {
    client.search.mockResolvedValue([]);
    client.products.mockResolvedValueOnce([]).mockResolvedValueOnce([book]);
    expect(await service.matchSeed({ ...seed, audibleId: null }, DOMAIN)).toBeNull();
    expect(await service.matchSeed({ ...seed, audibleId: 'B000000000' }, DOMAIN)).toBeNull();
    expect(await service.matchSeed(seed, DOMAIN)).toBe(book);
  });

  it('prefers an exact title over a more rated one that only shares the main title', async () => {
    const loose = { ...book, asin: 'B003P2WO5G', title: `${book.title}: A Companion Story`, ratingCount: 5000 };
    const exact = { ...book, ratingCount: 2 };
    client.search.mockResolvedValueOnce([loose, exact, { ...loose, asin: 'B003P2WO5H' }]);
    expect(await service.matchSeed({ ...seed, audibleId: null }, DOMAIN)).toBe(exact);
  });

  it('skips an edition that only its subtitle or its series number gives away', async () => {
    client.search.mockResolvedValueOnce([
      { ...book, subtitle: 'A Dramatised Adaptation', ratingCount: 50 },
      { ...book, collection: true, ratingCount: 40 },
      book,
    ]);
    expect(await service.matchSeed({ ...seed, audibleId: null }, DOMAIN)).toBe(book);
  });

  it('searches for a title that is entirely in brackets', async () => {
    const bracketed = { ...book, title: '[Untitled]' };
    client.search.mockResolvedValueOnce([bracketed]);
    expect(await service.matchSeed({ ...seed, title: '[Untitled]', audibleId: null }, DOMAIN)).toBe(bracketed);
    expect(client.search).toHaveBeenCalledWith('[Untitled]', seed.authors[0], DOMAIN);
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
      ['match', DOMAIN, expect.stringMatching(new RegExp(`^[a-f0-9]{64}:${ASIN}@3$`))],
      ['similar', DOMAIN, `${ASIN}@3`],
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
    expect(await cache.get('series', DOMAIN, `${seriesAsin}@3`)).toEqual([book, otherBook]);
    expect(client.seriesBooks).toHaveBeenCalledTimes(1);
    expect(client.products).toHaveBeenCalledExactlyOnceWith([ASIN, otherBook.asin], DOMAIN);
  });

  it('never matches a stand-in listing, even by its stored ID', async () => {
    const standIn = { ...book, placeholder: true as const };
    client.products.mockResolvedValue([standIn]);
    client.search.mockResolvedValue([standIn]);
    expect(await service.matchSeed(seed, DOMAIN)).toBeNull();
    expect(await service.readerTitles([ASIN], DOMAIN)).toEqual(new Map());
  });

  it('looks for another edition when the series lists only a stand-in for its first book', async () => {
    const standIn = { ...book, placeholder: true as const };
    const edition = { ...book, asin: 'B003P2WO5G', ratingCount: 12 };
    client.seriesBooks.mockResolvedValue([{ asin: ASIN, sequence: '1' }]);
    client.products.mockResolvedValue([standIn]);
    const companion = { ...edition, asin: 'B003P2WO5K', title: `${book.title}: A Companion Story`, ratingCount: 5000 };
    client.search.mockResolvedValueOnce([standIn, companion, edition]).mockResolvedValueOnce([standIn]);
    expect(await service.firstInSeries('B003P2WO5H', DOMAIN)).toEqual([edition]);
    expect(client.search).toHaveBeenCalledExactlyOnceWith(book.title, book.authors[0], DOMAIN);
    expect(await service.firstInSeries('B003P2WO5J', DOMAIN)).toEqual([]);
  });

  it('passes over a stand-in for a listing that is sold, without a search', async () => {
    const sold = { ...book, asin: 'B003P2WO5G' };
    client.seriesBooks.mockResolvedValue([
      { asin: ASIN, sequence: '1' },
      { asin: sold.asin, sequence: '1' },
    ]);
    client.products.mockResolvedValue([{ ...book, placeholder: true }, sold]);
    expect(await service.firstInSeries('B003P2WO5H', DOMAIN)).toEqual([sold]);
    expect(client.search).not.toHaveBeenCalled();
  });

  it('falls back to a collection that starts the series when no single first book is sold', async () => {
    client.seriesBooks.mockResolvedValue([
      { asin: ASIN, sequence: '1-3' },
      { asin: 'B003P2WO5G', sequence: '4' },
    ]);
    client.products.mockResolvedValue([book]);
    await service.firstInSeries('B003P2WO5H', DOMAIN);
    expect(client.products).toHaveBeenCalledExactlyOnceWith([ASIN], DOMAIN);
  });

  describe('readerTitles', () => {
    const OTHER_DOMAIN = DOMAIN === 'com' ? 'co.uk' : 'com';
    const asins = Array.from({ length: 41 }, (_, i) => `B${String(i).padStart(9, '0')}`);
    const answer = (batch: string[]) => batch.map((asin) => ({ ...book, asin }));

    it('asks in batches of 40, keeps answers for good and withdrawn titles for 30 days, and asks only for what is missing', async () => {
      vi.useFakeTimers();
      client.products.mockImplementation((batch) => Promise.resolve(answer(batch.filter((asin) => asin !== asins[0]))));
      const found = await service.readerTitles([...asins, ` ${asins[1].toLowerCase()} `, 'not/valid'], DOMAIN);
      expect([...found.keys()]).toEqual(asins.slice(1));
      // The last call asks the other store for the one this store does not have.
      expect(client.products.mock.calls.map(([batch, region]) => [batch.length, region])).toEqual([
        [40, DOMAIN],
        [1, DOMAIN],
        [1, OTHER_DOMAIN],
      ]);

      await vi.advanceTimersByTimeAsync(30 * DAY - 1);
      expect((await service.readerTitles([...asins, 'B999999999'], DOMAIN)).size).toBe(41);
      expect(client.products.mock.calls.slice(3)).toEqual([
        [['B999999999'], DOMAIN],
        [[asins[0]], OTHER_DOMAIN],
      ]);
      // After 30 days only the withdrawn title is asked for again; found ones are kept.
      await vi.advanceTimersByTimeAsync(1);
      await service.readerTitles(asins, DOMAIN);
      expect(client.products.mock.calls.slice(5)).toEqual([
        [[asins[0]], DOMAIN],
        [[asins[0]], OTHER_DOMAIN],
      ]);
    });

    it('returns what it has when a batch fails, and stops asking when the source is down', async () => {
      const lookup = new DiscoverSourceError('Bad lookup', 'lookup');
      client.products.mockImplementation((batch) => (batch.length > 1 ? Promise.reject(lookup) : Promise.resolve(answer(batch))));
      expect([...(await service.readerTitles(asins, DOMAIN)).keys()]).toEqual([asins[40]]);

      client.products.mockReset().mockRejectedValue(new DiscoverSourceError('HTTP 503', 'source'));
      expect([...(await service.readerTitles(asins, DOMAIN)).keys()]).toEqual([asins[40]]);
      expect(client.products).toHaveBeenCalledTimes(1);
    });

    it('does not keep a batch that came back with nothing', async () => {
      client.products.mockResolvedValue([]);
      await service.readerTitles([ASIN], DOMAIN);
      await service.readerTitles([ASIN], DOMAIN);
      expect(client.products.mock.calls.map(([, region]) => region)).toEqual([DOMAIN, OTHER_DOMAIN, DOMAIN, OTHER_DOMAIN]);
    });
  });
});
