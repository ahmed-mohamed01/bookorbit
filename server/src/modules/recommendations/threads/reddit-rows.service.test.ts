import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrowseHeaderDraft } from '../browse/browse-header';
import { mergeRedditLike, tooShort } from './reddit-rows-merge';
import { chooseSubreddits, isCollection, oncePerSeries, rankThreadBooks, RedditRowsService } from './reddit-rows.service';

afterEach(() => vi.restoreAllMocks());

const anchor = (title: string) => ({ key: title.toLowerCase(), title, sourceTitle: title, authors: ['A'] });

describe('chooseSubreddits', () => {
  it('takes at most two subreddits for the strongest lanes', () => {
    expect(chooseSubreddits({ litrpg: 0.6, science_fiction: 0.3, fantasy: 0.1 })).toEqual(['litrpg', 'progressionfantasy']);
  });

  it('skips lanes too weak to say anything', () => {
    expect(chooseSubreddits({ science_fiction: 0.4, fantasy: 0.1 })).toEqual(['printsf']);
  });
});

describe('rankThreadBooks', () => {
  it('ranks by how many threads agree, then by upvotes', () => {
    const ranked = rankThreadBooks([
      { title: 'One upvoted comment', author: 'A', threads: 1, topScore: 90 },
      { title: 'Three threads', author: 'B', threads: 3, topScore: 2 },
      { title: 'Two threads', author: 'C', threads: 2, topScore: 20 },
    ]);
    expect(ranked.map(({ title }) => title)).toEqual(['Three threads', 'Two threads', 'One upvoted comment']);
  });
});

const item = (workKey: string) => ({ workKey, title: workKey }) as BrowseHeaderDraft['items'][number];
const draft = (id: string, keys: string[], subtitle?: string): BrowseHeaderDraft => ({
  id,
  kind: 'list',
  source: id.startsWith('reddit:') ? 'web' : 'for_you',
  title: id,
  year: null,
  ...(subtitle ? { subtitle } : {}),
  items: keys.map(item),
});

describe('mergeRedditLike', () => {
  it('joins a More like Reddit list into the made row for the same book', () => {
    const { lists, personal } = mergeRedditLike(
      [draft('reddit:like:k1', ['a', 'b', 'c']), draft('reddit:sub:litrpg', ['x'])],
      [draft('more_like:k1', ['a', 'z'], 'Because you rated it 5 stars')],
    );
    expect(lists.map(({ id }) => id)).toEqual(['reddit:sub:litrpg']);
    expect(personal[0].items.map(({ workKey }) => workKey)).toEqual(['a', 'z', 'b', 'c']);
    expect(personal[0].subtitle).toBe('Because you rated it 5 stars · with picks from Reddit');
  });

  it('joins a Next after row too, and leaves lists for other books alone', () => {
    const { lists, personal } = mergeRedditLike([draft('reddit:like:k1', ['b']), draft('reddit:like:k2', ['c'])], [draft('because:k1', ['a'])]);
    expect(lists.map(({ id }) => id)).toEqual(['reddit:like:k2']);
    expect(personal[0].items.map(({ workKey }) => workKey)).toEqual(['a', 'b']);
  });
});

describe('Reddit row filters', () => {
  it('hides a Reddit row with fewer than five books', () => {
    expect(tooShort('reddit:like:k1', 4)).toBe(true);
    expect(tooShort('reddit:like:k1', 5)).toBe(false);
    expect(tooShort('npr:2026', 1)).toBe(false);
  });
});

describe('isCollection', () => {
  it('marks boxed sets and comic adaptations, not books', () => {
    expect(isCollection({ title: 'The Powder Mage Trilogy' })).toBe(true);
    expect(isCollection({ title: 'Mage Errant (Books 1-2)' })).toBe(true);
    expect(isCollection({ title: 'The First Law', seriesName: 'The First Law Comics' })).toBe(true);
    expect(isCollection({ title: 'The Blade Itself', seriesName: 'The First Law' })).toBe(false);
    expect(isCollection({ title: 'Mage Errant', seriesName: 'Mage Errant' })).toBe(false);
  });
});

describe('oncePerSeries', () => {
  it('keeps one entry per book or series', () => {
    const entries = ['The First Law', 'First Law trilogy', 'Mistborn'].map((title) => ({ book: { title } }));
    entries.push({ book: { title: 'The Well of Ascension', seriesName: 'Mistborn' } as { title: string } });
    entries.push({ book: { title: 'Mage Errant (Books 1-2)' } }, { book: { title: 'Mage Errant' } });
    expect(oncePerSeries(entries).map(({ book }) => book.title)).toEqual(['The First Law', 'Mistborn', 'Mage Errant (Books 1-2)']);
  });
});

describe('RedditRowsService', () => {
  function rows(plan: unknown) {
    const cache = {
      get: vi.fn(() => Promise.resolve(plan)),
      getMany: vi.fn(() => Promise.resolve(new Map())),
      set: vi.fn(() => Promise.resolve()),
    };
    const threads = { clubsEnabled: true, savedForAnchors: vi.fn(() => Promise.resolve(new Map())), collect: vi.fn(() => Promise.resolve(null)) };
    const web = { resolve: vi.fn() };
    const lists = {
      saveWebList: vi.fn(() => Promise.resolve()),
      redditLists: vi.fn((ids: string[]) =>
        Promise.resolve(ids.map((listId) => ({ listId, books: Array.from({ length: 5 }, (_, index) => ({ title: `Book ${index}` })), details: [] }))),
      ),
    };
    return { service: new RedditRowsService(cache as never, threads as never, web as never, lists as never), lists, web, threads };
  }

  it('serves only the lists the reader’s own plan names', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, lists } = rows({
      version: 4,
      savedAt: 0,
      like: [anchor('Lies')],
      subreddits: ['litrpg'],
    });
    const found = await service.listsFor(1, new Date());
    expect(found.map(({ listId }) => listId)).toEqual(['reddit:like:lies', 'reddit:sub:litrpg']);
    expect(lists.redditLists).toHaveBeenCalledTimes(2);
  });

  it('serves nothing without a current plan', async () => {
    const { service, lists } = rows({ version: 3, like: [], subreddits: [] });
    expect(await service.listsFor(1, new Date())).toEqual([]);
    expect(lists.redditLists).not.toHaveBeenCalled();
  });

  it('saves a row only when at least five books are real books with covers', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, lists, web } = rows(undefined);
    const books = Array.from({ length: 6 }, (_, index) => ({ title: `Book ${index}`, author: 'A', threads: 2, topScore: 1 }));
    web.resolve.mockResolvedValue({
      books: books.map(({ title }) => ({ title, authors: ['A'] })),
      details: books.map((_, index) => ({ coverUrl: index < 4 ? 'https://covers.example/x.jpg' : null })),
      failures: 0,
    });
    const save = (service as unknown as { save: (...args: unknown[]) => Promise<string | null> }).save.bind(service);
    expect(await save('reddit:sub:litrpg', 'From r/litrpg', { books, sources: [] }, 'r/litrpg', null)).toBeNull();
    expect(lists.saveWebList).not.toHaveBeenCalled();
  });

  it('titles the row with where it came from and links its most upvoted thread', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, lists, web } = rows(undefined);
    const books = Array.from({ length: 5 }, (_, index) => ({ title: `Book ${index}`, author: 'A', threads: 2, topScore: 1 }));
    web.resolve.mockResolvedValue({
      books: books.map(({ title }) => ({ title, authors: ['A'] })),
      details: books.map(() => ({ coverUrl: 'https://covers.example/x.jpg' })),
      failures: 0,
    });
    const sources = [
      { id: 'low1', subreddit: 'litrpg', score: 3 },
      { id: 'top1', subreddit: 'litrpg', score: 80 },
    ];
    const save = (service as unknown as { save: (...args: unknown[]) => Promise<string | null> }).save.bind(service);
    expect(await save('reddit:sub:litrpg', 'From r/litrpg', { books, sources }, 'r/litrpg', null)).toBe('reddit:sub:litrpg');
    expect(lists.saveWebList).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'web',
        title: 'r/litrpg · 2 threads: From r/litrpg',
        url: 'https://www.reddit.com/r/litrpg/comments/top1/',
      }),
      expect.any(Date),
    );
  });
});

describe('RedditRowsService retries', () => {
  const HOUR = 60 * 60 * 1000;
  const start = new Date('2026-12-27T00:00:00Z');

  const books = Array.from({ length: 6 }, (_, index) => ({ title: `Book ${index}`, author: 'A', threads: 2, topScore: 1 }));

  function stateful(like = false) {
    const plan = { version: 4, savedAt: 0, like: like ? [anchor('Lies')] : [], subreddits: like ? [] : ['litrpg'] };
    const store = new Map<string, unknown>([['feel:reddit-plan:1', plan]]);
    const cache = {
      get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
      getMany: vi.fn((kind: string, domain: string, keys: string[]) =>
        Promise.resolve(
          new Map(
            keys.flatMap((key) => {
              const entry = store.get(`${kind}:${domain}:${key}`);
              return entry ? [[key, entry]] : [];
            }),
          ),
        ),
      ),
      set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
        store.set(`${kind}:${domain}:${key}`, value);
        return Promise.resolve();
      }),
    };
    // A try that reads three times and saves nothing, as when the AI cap runs out mid-way.
    const collect = vi.fn((run: { remaining: number }): Promise<object | null> => {
      run.remaining -= 3;
      return Promise.resolve(null);
    });
    const resolve = vi.fn();
    const threads = {
      clubsEnabled: true,
      savedForAnchors: vi.fn(() => Promise.resolve(new Map([['lies', { books, sources: [], savedAt: start.getTime() }]]))),
      collect,
    };
    const lists = { saveWebList: vi.fn(() => Promise.resolve()), redditLists: vi.fn(() => Promise.resolve([])) };
    const service = new RedditRowsService(cache as never, threads as never, { resolve } as never, lists as never);
    const open = async (at: Date) => {
      vi.setSystemTime(at);
      await service.listsFor(1, at);
      await (service as unknown as { filling?: Promise<void> }).filling;
    };
    return { open, collect, resolve, store };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not read a subreddit again within six hours of a try that saved nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { open, collect, store } = stateful();
    for (let index = 0; index < 10; index += 1) await open(new Date(start.getTime() + index * 30 * 60 * 1000));
    expect(collect).toHaveBeenCalledTimes(1);
    expect(store.get('feel:reddit-sub:litrpg')).toMatchObject({ savedAt: 0, listId: null, triedAt: start.getTime() });
  });

  it('tries the subreddit again once six hours have passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { open, collect } = stateful();
    await open(start);
    await open(new Date(start.getTime() + 5 * HOUR));
    await open(new Date(start.getTime() + 6 * HOUR + 1));
    expect(collect).toHaveBeenCalledTimes(2);
  });

  it('waits six hours after a try whose book lookups failed, as its reads are already spent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { open, collect, resolve, store } = stateful();
    collect.mockImplementation((run) => {
      run.remaining -= 3;
      return Promise.resolve({ books, sources: [] });
    });
    resolve.mockResolvedValue({ books: [], details: [], failures: 6 });
    await open(start);
    await open(new Date(start.getTime() + HOUR));
    expect(resolve).toHaveBeenCalled();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(store.get('feel:reddit-sub:litrpg')).toMatchObject({ savedAt: 0, triedAt: start.getTime() });
  });

  it.each([0, 1])('uses the boxed-set lookup failure count (%i) to decide whether to retry', async (failures) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { open, collect, resolve, store } = stateful();
    collect.mockImplementation((run) => {
      run.remaining -= 3;
      return Promise.resolve({ books, sources: [] });
    });
    resolve
      .mockResolvedValueOnce({ books: [{ title: 'Book boxed set', seriesName: 'Series', authors: ['A'] }], details: [], failures: 0 })
      .mockResolvedValueOnce({ books: [], details: [], failures });
    await open(start);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(store.get('feel:reddit-sub:litrpg')).toEqual(
      failures ? { savedAt: 0, triedAt: start.getTime(), listId: null } : { savedAt: start.getTime(), listId: null },
    );
  });

  it('retries failed More like lookups after six hours without recording a completed row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { open, resolve, store } = stateful(true);
    resolve.mockResolvedValueOnce({ books: [], details: [], failures: 6 }).mockResolvedValue({ books: [], details: [], failures: 0 });
    await open(start);
    expect(store.has('feel:reddit-trait:like:lies')).toBe(false);
    await open(new Date(start.getTime() + HOUR));
    expect(resolve).toHaveBeenCalledTimes(1);
    await open(new Date(start.getTime() + 6 * HOUR));
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(store.get('feel:reddit-trait:like:lies')).toEqual({ savedAt: start.getTime(), listId: null });
  });

  it('starts no fill from page opens less than ten minutes apart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { open, collect } = stateful();
    for (let index = 0; index < 10; index += 1) await open(new Date(start.getTime() + index * 1000));
    expect(collect).toHaveBeenCalledTimes(1);
  });
});
