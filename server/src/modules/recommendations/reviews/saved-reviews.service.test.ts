import { Logger } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import { MemoryDiscoverCache } from '../discover-cache';
import type { SavedSiteData } from '../discover-ownership.repository';
import { DiscoverOwnershipService, type OwnedDiscoverItem } from '../discover-ownership.service';
import type { ListDetail } from '../lists/list-store.repository';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { workHash, workKey } from '../pipeline/work-identity';
import type { ThreadBook } from '../threads/thread-books';
import { SavedReviewsService } from './saved-reviews.service';

const book = { title: 'Azarinth Healer', author: 'Rhaegar', audibleId: 'B012345678' };
const key = workKey({ title: book.title, authors: [book.author] });
const reader = { id: 7, isSuperuser: false, permissions: [], contentFilters: EMPTY_CONTENT_FILTER_RULES } as unknown as RequestUser;
const review = (id: string, likes = 0) => ({ id, text: `Review ${id}`, rating: 4, likes });
const comment = { id: 'c1', text: 'Loved it', score: 3 };
const none = { ebook: null, audiobook: null };

afterEach(() => vi.restoreAllMocks());

function title(name: string, author: string, extra: object = {}) {
  return {
    asin: `ASIN-${name}`,
    title: name,
    subtitle: null,
    authors: [author],
    series: [],
    coverUrl: 'https://covers.test/1.jpg',
    year: 2020,
    description: 'About it',
    language: 'english',
    placeholder: false,
    ...extra,
  };
}

function setup({ owned = none as { ebook: number | null; audiobook: number | null }, restricted = false } = {}) {
  const cache = new MemoryDiscoverCache();
  const format = (ownedBookId: number | null) => ({ ownedBookId, requestId: null, requestStatus: null });
  const ownership = {
    isRestricted: vi.fn(() => restricted),
    annotate: vi.fn((items: BuiltItem[]) =>
      Promise.resolve(
        items.flatMap((item): OwnedDiscoverItem[] => {
          const mine = item.title === book.title ? owned : none;
          if (restricted && mine.ebook === null && mine.audiobook === null) return [];
          return [{ ...item, ebook: format(mine.ebook), audiobook: format(mine.audiobook) }];
        }),
      ),
    ),
  };
  const library = { savedSiteData: vi.fn<(ids: number[]) => Promise<SavedSiteData[]>>().mockResolvedValue([]) };
  const lists = { saved: vi.fn<(ids: string[]) => Promise<{ details: (ListDetail | null)[] }[]>>().mockResolvedValue([]) };
  const awards = { lookup: vi.fn(() => Promise.resolve(() => [])) };
  const likes = vi.fn(() => Promise.resolve([] as object[]));
  const store = Object.assign(cache, { likes });
  const service = new SavedReviewsService(store as never, ownership as never, library, lists as never, awards as never);
  const saveThreads = (books: ThreadBook[]) => cache.set('feel', 'threads', key, { version: 1, savedAt: 1, books });
  const saveMatch = (name: string, author: string, value: unknown = title(name, author)) =>
    cache.set('match', 'com', `${workHash({ title: name, authors: [author] })}@3`, value);
  return { service, cache, ownership, library, lists, likes, saveThreads, saveMatch };
}

const named = (name: string, threads: number, topScore = 1): ThreadBook => ({ title: name, author: 'Some Writer', threads, topScore });

describe('SavedReviewsService', () => {
  it("gives Hardcover's reviews and rating and the Reddit comments saved for the book", async () => {
    const { service, cache } = setup();
    await cache.set('feel', 'hardcover-reviews', key, { savedAt: 1, reviews: [review('h1')] });
    await cache.set('feel', 'v1', key, { profile: null, savedAt: 1, hardcoverAsked: true, rating: { rating: 4.2, count: 90 } });
    await cache.set('feel', 'thread-words', key, { comments: [comment] });
    expect(await service.forBook(book, reader, 'com')).toEqual({
      hardcover: [review('h1')],
      goodreads: [],
      siteRatings: [{ source: 'hardcover', rating: 4.2, count: 90 }],
      comments: [comment],
      alsoLiked: [],
    });
  });

  it('gives nothing for a book with nothing saved', async () => {
    const { service } = setup();
    expect(await service.forBook(book, reader, 'com')).toEqual({ hardcover: [], goodreads: [], siteRatings: [], comments: [], alsoLiked: [] });
  });

  describe("the library's own data", () => {
    const row = (extra: Partial<SavedSiteData> = {}): SavedSiteData => ({
      bookId: 3,
      title: book.title,
      audibleId: null,
      goodreadsId: '55',
      amazonId: null,
      provider: null,
      rating: null,
      count: null,
      ...extra,
    });

    it('adds Goodreads reviews and the Goodreads and Amazon ratings of a copy the reader can open', async () => {
      const { service, cache, library } = setup({ owned: { ebook: 3, audiobook: 4 } });
      await cache.set('feel', 'goodreads-page', '55', { savedAt: 1, genres: [], reviews: [review('g1')] });
      library.savedSiteData.mockResolvedValue([
        row({ provider: 'goodreads', rating: 4.5, count: 1_000 }),
        row({ provider: 'amazon', rating: 4.6, count: null }),
        row({ bookId: 4, provider: 'goodreads', rating: 3, count: 2 }),
      ]);
      const saved = await service.forBook(book, reader, 'com');
      expect(library.savedSiteData).toHaveBeenCalledWith([3, 4]);
      expect(saved.goodreads).toEqual([review('g1')]);
      expect(saved.ownGoodreadsIds).toEqual(['55']);
      expect(saved.siteRatings).toEqual([
        { source: 'goodreads', rating: 4.5, count: 1_000 },
        { source: 'amazon', rating: 4.6, count: null },
      ]);
    });

    it('shares a saved list match without looking up any other reader’s copies', async () => {
      const { service, cache, library } = setup();
      await cache.set('feel', 'goodreads-page', '55', { savedAt: 1, genres: [], reviews: [review('g1')] });
      await cache.set('feel', 'goodreads-open', key, { at: 1, from: 'list', goodreadsId: '55' });
      expect(await service.forBook(book, reader, 'com')).toMatchObject({ goodreads: [review('g1')] });
      expect(library.savedSiteData).not.toHaveBeenCalled();
    });

    it('reveals nothing of a book in a library the reader cannot open', async () => {
      const { service, cache, library } = setup();
      await cache.set('feel', 'goodreads-page', '55', { savedAt: 1, genres: [], reviews: [review('g1')] });
      library.savedSiteData.mockResolvedValue([row({ provider: 'goodreads', rating: 4.5, count: 1_000 })]);
      expect(await service.forBook(book, reader, 'com')).toMatchObject({ goodreads: [], siteRatings: [] });
      expect(library.savedSiteData).not.toHaveBeenCalled();
    });

    it('leaves out a copy that is another book, such as the first of a series named like this one', async () => {
      const { service, cache, library } = setup({ owned: { ebook: 3, audiobook: null } });
      await cache.set('feel', 'goodreads-page', '55', { savedAt: 1, genres: [], reviews: [review('g1')] });
      library.savedSiteData.mockResolvedValue([row({ title: 'A First Volume', provider: 'amazon', rating: 4.5 })]);
      expect(await service.forBook(book, reader, 'com')).toMatchObject({ goodreads: [], siteRatings: [] });
    });

    it('is not read for the server, whose summary every reader may see', async () => {
      const { service, ownership, library, lists, saveThreads } = setup({ owned: { ebook: 3, audiobook: null } });
      await saveThreads([named('Cradle', 2)]);
      expect(await service.forBook(book, null, 'com')).toMatchObject({ goodreads: [], alsoLiked: [] });
      expect(ownership.annotate).not.toHaveBeenCalled();
      expect(library.savedSiteData).not.toHaveBeenCalled();
      expect(lists.saved).not.toHaveBeenCalled();
    });
  });

  describe("Amazon's summary", () => {
    const url = 'https://www.amazon.com/dp/B000000001';
    const saveSummary = (cache: MemoryDiscoverCache, asin: string, text: string, savedAt: number) =>
      cache.set('feel', 'amazon-summary', asin, { text, url, savedAt });
    const row = (bookId: number, amazonId: string | null, extra: Partial<SavedSiteData> = {}): SavedSiteData => ({
      bookId,
      title: book.title,
      audibleId: null,
      goodreadsId: null,
      amazonId,
      provider: 'amazon',
      rating: 4.5,
      count: 10,
      ...extra,
    });

    it('gives the summary of a copy the reader can open, and of no other book', async () => {
      const { service, cache, library } = setup({ owned: { ebook: 3, audiobook: 4 } });
      await saveSummary(cache, 'B000000001', 'This book', 1);
      await saveSummary(cache, 'B000000002', 'Another book', 2);
      library.savedSiteData.mockResolvedValue([row(3, 'b000000001'), row(4, 'B000000002', { title: 'A First Volume' })]);
      expect((await service.forBook(book, reader, 'com')).amazonSummary).toEqual({ text: 'This book', url });
    });

    it('takes the most recently saved of several copies, in one read', async () => {
      const { service, cache, library } = setup({ owned: { ebook: 3, audiobook: 4 } });
      await saveSummary(cache, 'B000000001', 'Older', 1);
      await saveSummary(cache, 'B000000002', 'Newer', 2);
      library.savedSiteData.mockResolvedValue([row(3, 'B000000001'), row(4, 'B000000002')]);
      const getMany = vi.spyOn(cache, 'getMany');
      expect((await service.forBook(book, reader, 'com')).amazonSummary?.text).toBe('Newer');
      expect(getMany.mock.calls.filter(([, domain]) => domain === 'amazon-summary')).toHaveLength(1);
    });

    it('gives none for a book the reader cannot see or without a reader', async () => {
      for (const [owned, asking] of [
        [none, reader],
        [{ ebook: 3, audiobook: null }, null],
      ] as const) {
        const { service, cache, library } = setup({ owned });
        await saveSummary(cache, 'B000000001', 'Hidden', 1);
        library.savedSiteData.mockResolvedValue([row(3, 'B000000001')]);
        expect(await service.forBook(book, asking, 'com')).not.toHaveProperty('amazonSummary');
      }
    });

    it('gives a content-filtered reader none of a book the filters hide', async () => {
      const { cache, library, lists } = setup();
      await saveSummary(cache, 'B000000001', 'Hidden', 1);
      library.savedSiteData.mockResolvedValue([row(3, 'B000000001')]);
      const copy = { bookId: 3, status: 'present', title: book.title, authors: [book.author], audibleId: null, formats: ['epub'] };
      // The database applies the reader's content filters to this lookup: here they hide the only copy.
      const repository = {
        candidates: vi.fn((_works: unknown, _libraryIds: unknown, filters: RequestUser['contentFilters']) =>
          Promise.resolve(filters.excludeTagIds.length ? [] : [copy]),
        ),
      };
      const ownership = new DiscoverOwnershipService(
        repository as never,
        { findAccessibleLibraryIds: () => Promise.resolve([1]) },
        { checkAvailability: () => Promise.resolve([]) },
        { userHas: () => false } as never,
      );
      const service = new SavedReviewsService(
        Object.assign(cache, { likes: () => Promise.resolve([]) }) as never,
        ownership,
        library,
        lists as never,
        { lookup: () => Promise.resolve(() => []) } as never,
      );
      const filtered = { ...reader, contentFilters: { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [5] } };

      expect((await service.forBook(book, reader, 'com')).amazonSummary?.text).toBe('Hidden');
      expect(await service.forBook(book, filtered, 'com')).not.toHaveProperty('amazonSummary');
    });

    it('keeps the ratings and reviews when the summaries cannot be read', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { service, cache, library } = setup({ owned: { ebook: 3, audiobook: null } });
      await cache.set('feel', 'goodreads-page', '55', { savedAt: 1, genres: [], reviews: [review('g1')] });
      library.savedSiteData.mockResolvedValue([row(3, 'B000000001', { goodreadsId: '55' })]);
      const getMany = cache.getMany.bind(cache);
      vi.spyOn(cache, 'getMany').mockImplementation((kind, domain, ids) =>
        domain === 'amazon-summary' ? Promise.reject(new RangeError('Summary text')) : getMany(kind, domain, ids),
      );
      const saved = await service.forBook(book, reader, 'com');
      expect(saved).toMatchObject({ goodreads: [review('g1')], siteRatings: [{ source: 'amazon', rating: 4.5, count: 10 }] });
      expect(saved).not.toHaveProperty('amazonSummary');
      expect(warn.mock.calls.map(([line]) => String(line))).toEqual([expect.stringContaining('source=amazon_summary')]);
    });
  });

  describe('books liked alongside', () => {
    it('gives those with a saved card, most threads first, without the book itself and without internal fields', async () => {
      const { service, saveThreads, saveMatch, lists, likes } = setup();
      await saveThreads([named('Cradle', 2), named('No Card', 9), named('Mother of Learning', 5), { ...named(book.title, 8), author: book.author }]);
      await saveMatch('Mother of Learning', 'Some Writer');
      await saveMatch('No Card', 'Some Writer', null);
      const detail = {
        workKey: 'cradle',
        title: 'Cradle',
        subtitle: null,
        authors: ['Some Writer'],
        seriesName: null,
        seriesIndex: null,
        coverUrl: 'https://covers.test/2.jpg',
        year: 2016,
        description: null,
        audibleId: null,
        isbn13: null,
        language: null,
        reason: { kind: 'list', listTitle: 'x', otherListCount: 0 },
        retryAt: 'later',
        coverSought: true,
      } as ListDetail;
      lists.saved.mockResolvedValue([{ details: [null, detail] }]);
      likes.mockResolvedValue([{ workKey: 'cradle', title: 'Cradle', authors: ['Some Writer'] }]);
      const { alsoLiked } = await service.forBook(book, reader, 'com');
      expect(lists.saved).toHaveBeenCalledWith([`reddit:like:${key}`]);
      expect(alsoLiked.map(({ book: { title: name }, threads }) => [name, threads])).toEqual([
        ['Mother of Learning', 5],
        ['Cradle', 2],
      ]);
      expect(alsoLiked[1].book).toEqual({
        workKey: 'cradle',
        title: 'Cradle',
        subtitle: null,
        authors: ['Some Writer'],
        seriesName: null,
        seriesIndex: null,
        coverUrl: 'https://covers.test/2.jpg',
        year: 2016,
        description: null,
        audibleId: null,
        isbn13: null,
        language: null,
        reason: null,
        awards: [],
        ebook: { ownedBookId: null, requestId: null, requestStatus: null },
        audiobook: { ownedBookId: null, requestId: null, requestStatus: null },
        liked: true,
      });
    });

    it.each([
      ['the exact title', ['Third Rung', 'First Rung', 'Ladder of Ash'], 'Ladder of Ash'],
      ['else the first volume', ['Third Rung', 'Unnumbered Rung', 'Early Rung', 'First Rung'], 'First Rung'],
    ])('takes from several saved cards of one series %s', async (_, names, expected) => {
      const { service, saveThreads, lists } = setup();
      await saveThreads([named('Ladder of Ash', 2)]);
      const index: Record<string, string | null> = {
        'Third Rung': '3',
        'First Rung': '1',
        'Early Rung': '0.5',
        'Ladder of Ash': '10',
        'Unnumbered Rung': null,
      };
      const details = names.map((name) => ({
        workKey: name,
        title: name,
        subtitle: null,
        authors: ['Some Writer'],
        seriesName: 'Ladder of Ash',
        seriesIndex: index[name],
        coverUrl: null,
        year: 2016,
        description: null,
        audibleId: null,
        isbn13: null,
        language: null,
      }));
      lists.saved.mockResolvedValue([{ details: details as unknown as ListDetail[] }]);
      expect((await service.forBook(book, reader, 'com')).alsoLiked.map(({ book: { title: name } }) => name)).toEqual([expected]);
    });

    it('gives at most twelve, each once', async () => {
      const { service, saveThreads, saveMatch } = setup();
      const names = Array.from({ length: 15 }, (_, index) => `Book ${String.fromCharCode(65 + index)}x`);
      await saveThreads([...names.map((name, index) => named(name, 20 - index)), named('Book Ax!', 1)]);
      for (const name of names) await saveMatch(name, 'Some Writer');
      const { alsoLiked } = await service.forBook(book, reader, 'com');
      expect(alsoLiked.map(({ threads }) => threads)).toEqual(names.slice(0, 12).map((_, index) => 20 - index));
    });

    it('reads the cards in one go, however many books the threads name', async () => {
      const { service, cache, saveThreads } = setup();
      await saveThreads(Array.from({ length: 200 }, (_, index) => named(`Tale of ${index} winters`, 1)));
      const getMany = vi.spyOn(cache, 'getMany');
      await service.forBook(book, reader, 'com');
      const matches = getMany.mock.calls.filter(([kind]) => kind === 'match');
      expect(matches).toHaveLength(1);
      expect(matches[0][2].length).toBeLessThanOrEqual(60);
    });

    it('shows a reader with content filters only books they can open', async () => {
      const { service, saveThreads, saveMatch } = setup({ restricted: true });
      await saveThreads([named('Cradle', 2)]);
      await saveMatch('Cradle', 'Some Writer');
      expect((await service.forBook(book, reader, 'com')).alsoLiked).toEqual([]);
    });

    it('looks past the first twelve for a reader with content filters', async () => {
      const { service, ownership, saveThreads, saveMatch } = setup({ restricted: true });
      const names = Array.from({ length: 15 }, (_, index) => `Shelf Book ${String.fromCharCode(65 + index)}`);
      await saveThreads(names.map((name, index) => named(name, 20 - index)));
      for (const name of names) await saveMatch(name, 'Some Writer');
      const format = { ownedBookId: null, requestId: null, requestStatus: null };
      ownership.annotate.mockImplementationOnce((items) =>
        Promise.resolve(items.filter(({ title: name }) => name === names[14]).map((item) => ({ ...item, ebook: format, audiobook: format }))),
      );
      expect((await service.forBook(book, reader, 'com')).alsoLiked.map(({ book: { title: name } }) => name)).toEqual([names[14]]);
    });
  });

  it('only reads: it writes nothing saved, starts no fill and makes no request', async () => {
    const { cache, ownership, library, lists, saveThreads, saveMatch } = setup({ owned: { ebook: 3, audiobook: null } });
    await cache.set('feel', 'thread-words', key, { comments: [comment] });
    await saveThreads([named('Cradle', 2), named('Never Looked Up', 1)]);
    await saveMatch('Cradle', 'Some Writer');
    const called = new Set<string>();
    // Every call to what the service is given is noted, so one it should not make cannot go unseen.
    const watched = <T extends object>(name: string, target: T) =>
      new Proxy(target, {
        get: (object, property) => {
          const value: unknown = Reflect.get(object, property);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            called.add(`${name}.${String(property)}`);
            return (value as (...input: unknown[]) => unknown).apply(object, args);
          };
        },
      });
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no request expected'));
    const service = new SavedReviewsService(
      watched('cache', cache) as never,
      watched('ownership', ownership) as never,
      watched('library', library),
      watched('lists', lists) as never,
      watched('awards', { lookup: () => Promise.resolve(() => []) }) as never,
    );
    expect(await service.forBook(book, reader, 'com')).toMatchObject({ comments: [comment], alsoLiked: [{ threads: 2 }] });
    expect([...called].sort()).toEqual([
      'awards.lookup',
      'cache.get',
      'cache.getMany',
      'cache.likes',
      'library.savedSiteData',
      'lists.saved',
      'ownership.annotate',
      'ownership.isRestricted',
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it('gives the rest when one source cannot be read, and logs no text', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, cache, ownership } = setup();
    await cache.set('feel', 'thread-words', key, { comments: [comment] });
    const get = cache.get.bind(cache);
    vi.spyOn(cache, 'get').mockImplementation((kind, domain, id) =>
      domain === 'hardcover-reviews' ? Promise.reject(new RangeError('Review text')) : get(kind, domain, id),
    );
    ownership.annotate.mockRejectedValue(new Error('Azarinth Healer'));
    expect(await service.forBook(book, reader, 'com')).toEqual({ hardcover: [], goodreads: [], siteRatings: [], comments: [comment], alsoLiked: [] });
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(
        /^\[discover\.saved_reviews\] \[fail\] workKey=\w+ source=hardcover durationMs=\d+ errorClass=RangeError error="read failed" - .+$/,
      ),
      expect.stringMatching(
        /^\[discover\.saved_reviews\] \[fail\] workKey=\w+ source=library durationMs=\d+ errorClass=Error error="read failed" - .+$/,
      ),
    ]);
  });
});
