import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { workKey } from '../pipeline/work-identity';
import type { WebResult } from '../web/web-search.client';
import { RedditThreadsService, type RedditThreadAnchor } from './reddit-threads.service';
import type { RedditClient } from './reddit.client';

const anchor: RedditThreadAnchor = { title: 'Chrysalis', authors: ['RinoZ'], priority: 'recent' };
const thread = { id: 'abc1', title: 'Books like Chrysalis?', body: '', score: 10, subreddit: 'litrpg', createdAt: 0 };
const comments = [{ id: 'c1', body: 'Try Azarinth Healer', score: 10 }];
const DAY = 24 * 60 * 60 * 1000;
const savedKey = `feel:threads:${workKey(anchor)}`;
const outageCodes = ['off', 'slot-empty', 'budget', 'provider-auth', 'model-missing', 'provider-down', 'quota'] as const;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function service({
  underCap = true,
  charges = [true, true],
  searchUrl = null,
  results = [],
}: { underCap?: boolean; charges?: boolean[]; searchUrl?: string | null; results?: WebResult[] } = {}) {
  const store = new Map<string, unknown>();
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
    setMany: vi.fn((kind: string, domain: string, values: ReadonlyMap<string, unknown>) => {
      for (const [key, value] of values) store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
  };
  const reddit = {
    enabled: true,
    searchThreads: vi
      .fn<(...args: Parameters<RedditClient['searchThreads']>) => Promise<(typeof thread)[] | null>>()
      .mockResolvedValue([thread, { ...thread, id: 'abc2' }]),
    thread: vi.fn<RedditClient['thread']>().mockImplementation((_run, id) => Promise.resolve({ post: { ...thread, id }, comments })),
    topPosts: vi.fn<RedditClient['topPosts']>().mockResolvedValue([thread, { ...thread, id: 'abc2' }]),
    newestPosts: vi.fn<RedditClient['newestPosts']>().mockResolvedValue([]),
  };
  const charge = vi.fn();
  for (const answer of charges) charge.mockResolvedValueOnce(answer);
  charge.mockResolvedValue(false);
  const feelAi = {
    serverChoice: vi.fn(() => Promise.resolve({ connectionId: 1, model: 'fast' })),
    underCap: vi.fn(() => Promise.resolve(underCap)),
    charge,
  };
  const ai = {
    complete: vi.fn<() => Promise<{ json?: { books: Record<string, unknown>[] } }>>(() =>
      Promise.resolve({ json: { books: [{ title: 'Azarinth Healer', author: 'Rhaegar', sentiment: 'recommend', comments: ['c1'] }] } }),
    ),
  };
  const webLists = { settings: vi.fn(() => Promise.resolve({ searchUrl })) };
  const search = { search: vi.fn(() => Promise.resolve({ results })) };
  const threads = new RedditThreadsService(cache as never, reddit as never, feelAi as never, ai as never, webLists as never, search as never);
  const fill = async (anchors = [anchor]) => {
    await threads.forAnchors(anchors);
    await (threads as unknown as { filling?: Promise<void> }).filling;
  };
  const wordsSaved = () => (threads as unknown as { savingWords: Promise<void> }).savingWords;
  return { fill, store, reddit, feelAi, ai, search, threads, cache, wordsSaved };
}

describe('RedditThreadsService AI cap', () => {
  it('charges each AI call to the shared daily cap before making it', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { fill, feelAi, ai, store } = service();
    await fill();
    expect(feelAi.charge).toHaveBeenCalledTimes(2);
    expect(ai.complete).toHaveBeenCalledTimes(2);
    expect(feelAi.charge.mock.invocationCallOrder[0]).toBeLessThan(ai.complete.mock.invocationCallOrder[0]);
    expect(store.get(`feel:threads:${workKey(anchor)}`)).toMatchObject({ version: 1 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`[discover.reddit_threads] [end] anchor=${workKey(anchor)} `));
  });

  it('saves mentions gathered before the daily AI cap as a degraded answer', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { fill, ai, store } = service({ charges: [true] });
    await fill();
    expect(ai.complete).toHaveBeenCalledTimes(1);
    expect(store.get(savedKey)).toMatchObject({
      degraded: true,
      books: [{ title: 'Azarinth Healer' }],
      sources: [{ id: 'abc1' }],
    });
  });

  it('stops without saving when the daily AI cap leaves no mentions', async () => {
    const { fill, ai, store } = service({ charges: [false] });
    await fill();
    expect(ai.complete).not.toHaveBeenCalled();
    expect(store.has(savedKey)).toBe(false);
  });

  it.each(outageCodes)('stops the whole fill when extraction reports %s', async (code) => {
    const { fill, reddit, ai, store } = service();
    ai.complete.mockRejectedValue(new AiError(code, 'model unavailable'));
    await fill([anchor, { ...anchor, title: 'Other', seriesName: anchor.title }]);
    expect(reddit.searchThreads).toHaveBeenCalledOnce();
    expect(reddit.thread).toHaveBeenCalledOnce();
    expect(store.has(savedKey)).toBe(false);
  });

  it.each(['invalid JSON', 'a refusal'])('keeps earlier mentions when a thread gets %s', async (failure) => {
    const { fill, ai, store } = service();
    const good = await ai.complete.getMockImplementation()!();
    ai.complete.mockResolvedValueOnce(good);
    if (failure === 'invalid JSON') ai.complete.mockRejectedValueOnce(new AiError('invalid-json', 'bad output'));
    else ai.complete.mockResolvedValueOnce({});
    await fill();
    expect(store.get(savedKey)).toMatchObject({
      degraded: true,
      books: [{ title: 'Azarinth Healer' }],
      sources: [{ id: 'abc1' }],
    });
  });

  it('spends no further thread read once the daily AI cap is known to be exhausted', async () => {
    const { fill, feelAi, reddit, store } = service();
    feelAi.underCap.mockResolvedValue(false).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await fill();
    expect(reddit.thread).toHaveBeenCalledOnce();
    expect(store.get(savedKey)).toMatchObject({ degraded: true, sources: [{ id: 'abc1' }] });
  });

  it('saves nothing when the monthly Reddit cap stops the search', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { fill, reddit, store } = service();
    reddit.searchThreads.mockImplementation((run) => {
      run.blockedMonth = '2026-12';
      return Promise.resolve(null);
    });
    await fill([anchor, { ...anchor, title: 'Other' }]);
    expect(store.has(`feel:threads:${workKey(anchor)}`)).toBe(false);
    expect(reddit.searchThreads).toHaveBeenCalledTimes(1);
  });

  it('saves nothing when the cap stops a thread read part way through an anchor', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { fill, reddit, store } = service();
    reddit.thread.mockImplementation((run) => {
      run.blockedMonth = '2026-12';
      return Promise.resolve(null);
    });
    await fill();
    expect(store.has(`feel:threads:${workKey(anchor)}`)).toBe(false);
  });

  it('keeps the threads an answer came from', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { fill, store } = service();
    await fill();
    expect(store.get(`feel:threads:${workKey(anchor)}`)).toMatchObject({ sources: [{ id: 'abc1', subreddit: 'litrpg' }, { id: 'abc2' }] });
  });

  it('asks Reddit nothing once the cap is spent', async () => {
    const { fill, reddit, ai } = service({ underCap: false });
    await fill();
    expect(reddit.searchThreads).not.toHaveBeenCalled();
    expect(ai.complete).not.toHaveBeenCalled();
  });

  it('logs a failed anchor with its work key', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { fill, reddit } = service();
    reddit.searchThreads.mockRejectedValueOnce(new Error('HTTP 403'));
    await fill();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.reddit_threads] [fail] anchor=${workKey(anchor)} `));
  });
});

const searchUrl = 'https://search.example';
const previews = ['one', 'two', 'three', 'four'].map((id) => ({
  url: `https://www.reddit.com/r/books/comments/${id}/recommendations`,
  title: thread.title,
  snippet: 'Try Azarinth Healer by Rhaegar.',
}));

describe('Reddit thread sources', () => {
  it.each(['off', 'capped', 'failing'])('extracts weak evidence from previews when paid reads are %s', async (mode) => {
    const { fill, reddit, ai, search, store } = service({ searchUrl, results: previews, charges: Array<boolean>(4).fill(true) });
    reddit.enabled = mode !== 'off';
    reddit.thread.mockResolvedValue(null);
    ai.complete.mockResolvedValue({
      json: { books: [{ title: 'Azarinth Healer', author: 'Rhaegar', sentiment: 'recommend', comments: ['preview'] }] },
    });
    await fill();
    expect(search.search).toHaveBeenCalledWith(searchUrl, 'site:reddit.com "Chrysalis" "RinoZ" (like OR similar OR recommendations)');
    expect(reddit.searchThreads).not.toHaveBeenCalled();
    expect(reddit.thread).toHaveBeenCalledTimes(mode === 'off' ? 0 : 4);
    expect(ai.complete).toHaveBeenCalledTimes(4);
    expect(ai.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.stringContaining('"body":"","comments":[{"id":"preview","text":"Try Azarinth Healer by Rhaegar."}]'),
      }),
    );
    expect(store.get(`feel:threads:${workKey(anchor)}`)).toMatchObject({
      degraded: mode !== 'off',
      books: [{ title: 'Azarinth Healer', threads: 4, evidence: 2, topScore: 0 }],
    });
  });

  it('enriches distinct relevant previews and prefers full comments', async () => {
    const { fill, reddit, ai } = service({
      searchUrl,
      results: [previews[0], { ...previews[0], url: previews[0].url + '/other' }, { ...previews[1], title: 'Unrelated' }, previews[2]],
    });
    await fill();
    expect(reddit.thread.mock.calls).toEqual([
      [expect.anything(), 'one', 60],
      [expect.anything(), 'three', 60],
    ]);
    expect(reddit.searchThreads).not.toHaveBeenCalled();
    expect(ai.complete).toHaveBeenCalledWith(expect.objectContaining({ user: expect.stringContaining('"id":"c1"') }));
  });

  it('uses paid search when SearXNG returns no Reddit threads', async () => {
    const { fill, reddit } = service({ searchUrl, results: [{ ...previews[0], url: 'https://example.org' }] });
    await fill();
    expect(reddit.searchThreads).toHaveBeenCalledOnce();
  });

  it('saves a full answer when Reddit search works during a SearXNG outage', async () => {
    const { fill, search, reddit, store } = service({ searchUrl });
    search.search.mockRejectedValue(new Error('search unavailable'));
    await fill();
    expect(reddit.searchThreads).toHaveBeenCalledOnce();
    expect(store.get(savedKey)).toMatchObject({ degraded: false, books: [{ title: 'Azarinth Healer', threads: 2 }] });
  });

  it('takes an author given as Unknown for no author, so the book keeps the one another thread names', async () => {
    const { fill, ai, store } = service();
    const named = (author: string) => ({ json: { books: [{ title: 'Azarinth Healer', author, sentiment: 'recommend', comments: ['c1'] }] } });
    ai.complete.mockResolvedValueOnce(named('Unknown')).mockResolvedValueOnce(named('Rhaegar'));
    await fill();
    expect(store.get(savedKey)).toMatchObject({ books: [{ author: 'Rhaegar', threads: 2 }] });
  });

  it('skips a gone thread without marking the answer degraded', async () => {
    const { fill, reddit, store } = service();
    reddit.thread.mockResolvedValueOnce('gone');
    await fill();
    expect(store.get(savedKey)).toMatchObject({ degraded: false, sources: [{ id: 'abc2' }] });
  });

  it('keeps the saved books when every thread reads as gone', async () => {
    const { fill, reddit, store } = service();
    await fill();
    const before = store.get(savedKey) as { savedAt: number; books: unknown[] };
    store.set(savedKey, { ...before, savedAt: before.savedAt - 31 * 24 * 60 * 60 * 1000 });
    reddit.thread.mockResolvedValue('gone');
    await fill();
    expect(store.get(savedKey)).toMatchObject({ degraded: true, books: before.books });
  });

  it('waits an hour after a failed run before spending reads again', async () => {
    const { fill, reddit, ai } = service();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    ai.complete.mockRejectedValue(new AiError('provider-down', 'model unavailable'));
    await fill();
    await fill();
    expect(reddit.searchThreads).toHaveBeenCalledOnce();
    clock.mockReturnValue(start + 61 * 60 * 1000);
    await fill();
    expect(reddit.searchThreads).toHaveBeenCalledTimes(2);
  });

  it('marks a transient thread failure degraded even when another thread answers', async () => {
    const { fill, reddit, store } = service();
    reddit.thread.mockResolvedValueOnce(null);
    await fill();
    expect(store.get(savedKey)).toMatchObject({ degraded: true, sources: [{ id: 'abc2' }] });
  });

  it('qualifies the Cradle search with the first author without retrying on the title alone', async () => {
    const { fill, search, reddit } = service({ searchUrl });
    reddit.searchThreads.mockResolvedValue([]);
    await fill([{ ...anchor, title: 'Cradle', authors: ['Will Wight', 'Another author'] }]);
    const query = '"Cradle" "Will Wight" (like OR similar OR recommendations)';
    expect(search.search).toHaveBeenCalledExactlyOnceWith(searchUrl, `site:reddit.com ${query}`);
    expect(reddit.searchThreads).toHaveBeenCalledExactlyOnceWith(expect.anything(), query, 10);
    expect(reddit.thread).not.toHaveBeenCalled();
  });

  it('reads threads mentioning either the anchor title or its series', async () => {
    const cradleBook = { ...anchor, title: 'Unsouled', authors: ['Will Wight'], seriesName: 'Cradle' };
    const { fill, reddit, store } = service();
    reddit.searchThreads.mockResolvedValue([
      { ...thread, id: 'series', title: 'What should I read after Cradle?' },
      { ...thread, id: 'book', title: 'Recommendations', body: 'Anything like Unsouled?' },
      { ...thread, id: 'other', title: 'Other books by Will Wight?' },
    ]);
    await fill([cradleBook]);
    expect(reddit.thread.mock.calls.map(([, id]) => id)).toEqual(['series', 'book']);
    expect(store.get(`feel:threads:${workKey(cradleBook)}`)).toMatchObject({ books: [{ title: 'Azarinth Healer', threads: 2 }] });
  });

  it('allocates reads to club then recent then favourite anchors in the same run', async () => {
    const { fill, reddit } = service();
    reddit.searchThreads.mockResolvedValue([]);
    await fill([{ ...anchor, title: 'Older', priority: 'favourite' }, anchor, { ...anchor, title: 'Club read', priority: 'club' }]);
    const run = expect.objectContaining({ remaining: 40, rateLimited: false });
    expect(reddit.searchThreads).toHaveBeenNthCalledWith(1, run, expect.stringContaining('Club read'), 10);
    expect(reddit.searchThreads).toHaveBeenNthCalledWith(2, run, expect.stringContaining('Chrysalis'), 10);
    expect(reddit.searchThreads).toHaveBeenNthCalledWith(3, run, expect.stringContaining('Older'), 10);
  });
});

describe('Degraded Reddit thread retries', () => {
  const start = Date.UTC(2026, 11, 27);

  it('backs off by 1, 3, 7 and 30 days, preserving a better legacy answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { fill, reddit, store } = service();
    const previous = {
      version: 1,
      degraded: true,
      savedAt: start,
      books: [{ title: 'Earlier book' }, { title: 'Another book' }],
      sources: [{ id: 'earlier' }],
    };
    store.set(savedKey, previous);
    reddit.thread.mockResolvedValue(null);
    let due = start;
    for (const [index, days] of [1, 3, 7, 30, 30].entries()) {
      due += days * DAY;
      vi.setSystemTime(due - 1);
      await fill();
      expect(reddit.searchThreads).toHaveBeenCalledTimes(index);
      vi.setSystemTime(due);
      await fill();
      expect(reddit.searchThreads).toHaveBeenCalledTimes(index + 1);
      expect(store.get(savedKey)).toMatchObject({ ...previous, triedAt: due, degradedTries: index + 2 });
    }
  });

  it('resets the retry count after a full answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start + 30 * DAY);
    const { fill, store, reddit } = service();
    store.set(savedKey, { version: 1, savedAt: start, books: [{ title: 'Earlier book' }], degraded: true, degradedTries: 4 });
    await fill();
    expect(store.get(savedKey)).toMatchObject({ degraded: false });
    expect(store.get(savedKey)).not.toHaveProperty('degradedTries');
    vi.setSystemTime(start + 60 * DAY);
    reddit.thread.mockResolvedValue(null);
    await fill();
    expect(store.get(savedKey)).toMatchObject({ degraded: true, degradedTries: 1 });
  });
});

describe('r/Fantasy book clubs', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  it.each(['disabled', 'capped'])('skips club posts and previews when the paid client is %s', async (state) => {
    const { reddit, ai, search, threads } = service();
    if (state === 'disabled') reddit.enabled = false;
    reddit.searchThreads.mockResolvedValue(null);
    expect(await threads.clubPicks(now)).toBeNull();
    expect(reddit.searchThreads).toHaveBeenCalledTimes(state === 'disabled' ? 0 : 1);
    expect(reddit.thread).not.toHaveBeenCalled();
    expect(search.search).not.toHaveBeenCalled();
    expect(ai.complete).not.toHaveBeenCalled();
  });

  it('gives a running club refresh priority over queued personal anchors', async () => {
    const { fill, reddit, threads } = service();
    const search = Promise.withResolvers<null>();
    reddit.searchThreads.mockReturnValueOnce(search.promise);
    const club = threads.clubPicks(now);
    const personal = fill();
    await vi.waitFor(() => expect(reddit.searchThreads).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(reddit.searchThreads.mock.calls[0][3]).toBe('Fantasy');
    search.resolve(null);
    await Promise.all([club, personal]);
    expect(reddit.searchThreads).toHaveBeenCalledTimes(2);
    expect(reddit.searchThreads.mock.calls[1][1]).toContain(anchor.title);
  });

  const post = (id: string, title: string, createdAt = now.getTime()) => ({ ...thread, id, title, subreddit: 'Fantasy', createdAt });
  const decemberHub = 'r/Fantasy December Megathread and Book Club hub. Get your links here!';

  it('reads only the newest eligible hub, charging AI once and checking evidence', async () => {
    const { reddit, ai, feelAi, threads } = service();
    const hub = post('abc1', decemberHub.replace('December', 'December 2026'), Date.parse('2026-11-30T12:00:00Z'));
    const body = 'December Nebula Club pick: Copper Moon by Ada Vale. Short Fiction Book Club: Tiny Stars by Jo Ray.';
    reddit.searchThreads
      .mockResolvedValueOnce([
        post('abc2', decemberHub, Date.parse('2026-11-29T12:00:00Z')),
        post('abc3', decemberHub.replace('December', 'November')),
        post('abc4', 'Short Fiction Book Club December Megathread and Book Club hub'),
        { ...post('abc5', decemberHub), subreddit: 'Other' },
        post('abc6', decemberHub.replace('December', 'December 2025')),
        hub,
      ])
      .mockResolvedValueOnce([]);
    reddit.thread.mockResolvedValue({ post: { ...hub, body }, comments: [] });
    ai.complete.mockResolvedValue({
      json: {
        books: [
          { title: 'Copper Moon', author: 'Ada Vale', club: 'Nebula Club' },
          { title: 'Tiny Stars', author: 'Jo Ray', club: 'Short Fiction Book Club' },
          { title: 'Unsupported title' },
        ],
      },
    });

    expect(await threads.clubPicks(now)).toEqual({
      partial: false,
      books: new Map([
        ['2026-12', [{ title: 'Copper Moon', authors: ['Ada Vale'], clubName: 'r/Fantasy Nebula Club', seriesName: null, seriesIndex: null }]],
      ]),
    });
    const run = expect.objectContaining({ priority: 'club', remaining: 3 });
    expect(reddit.searchThreads).toHaveBeenNthCalledWith(1, run, '"Book Club hub" Megathread', 10, 'Fantasy');
    expect(reddit.searchThreads).toHaveBeenNthCalledWith(2, run, '("December 2026" OR "January 2027") (read OR selection OR pick)', 10, 'Fantasy');
    expect(reddit.searchThreads).toHaveBeenCalledTimes(2);
    expect(reddit.thread).toHaveBeenCalledExactlyOnceWith(run, hub.id, 0);
    expect(feelAi.charge).toHaveBeenCalledTimes(1);
    expect(ai.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        system: expect.stringContaining('December 2026'),
        user: expect.stringContaining(body),
      }),
    );
  });

  it.each(['the daily calls are spent', 'the last call goes to another job', 'the AI is off'])(
    'says a club post went unread when %s',
    async (why) => {
      const { reddit, ai, feelAi, threads } = service({
        underCap: why !== 'the daily calls are spent',
        charges: [why !== 'the last call goes to another job'],
      });
      const hub = post('abc1', decemberHub);
      reddit.searchThreads.mockResolvedValueOnce([hub]).mockResolvedValueOnce([]);
      reddit.thread.mockResolvedValue({ post: { ...hub, body: 'December Nebula Club pick: Copper Moon by Ada Vale.' }, comments: [] });
      if (why === 'the AI is off') feelAi.serverChoice.mockRejectedValue(new Error('off'));

      expect(await threads.clubPicks(now)).toEqual({ partial: true, books: new Map() });
      expect(ai.complete).not.toHaveBeenCalled();
    },
  );

  it('parses current and next UTC month titles without fetching posts or charging AI', async () => {
    const { reddit, ai, feelAi, threads } = service({ underCap: false });
    reddit.searchThreads
      .mockResolvedValueOnce([post('abc1', 'Nebula Club December 2026 selection: Copper Moon by Ada Vale')])
      .mockResolvedValueOnce([
        post('abc2', 'HEA Book Club January 2027 read: Winter Orbit by Ilona Vale'),
        post('abc3', 'Other Club January 2027 pick: Pale River by Jo Ray'),
        post('abc4', 'Short Fiction Book Club December 2026 pick: Tiny Stars by Jo Ray'),
        post('abc5', 'Nebula Club November 2026 read: Old Moon by Ada Vale'),
        post('abc6', 'Nebula Club January 2026 read: Last January by Ada Vale'),
        post('abc7', 'Nebula Club February 2027 read: Future Moon by Ada Vale'),
      ]);

    expect(await threads.clubPicks(now)).toEqual({
      partial: false,
      books: new Map([
        ['2026-12', [expect.objectContaining({ title: 'Copper Moon', authors: ['Ada Vale'], clubName: 'r/Fantasy Nebula Club' })]],
        [
          '2027-01',
          [
            expect.objectContaining({ title: 'Winter Orbit', authors: ['Ilona Vale'], clubName: 'r/Fantasy HEA Book Club' }),
            expect.objectContaining({ title: 'Pale River', authors: ['Jo Ray'] }),
          ],
        ],
      ]),
    });
    expect(reddit.thread).not.toHaveBeenCalled();
    expect(feelAi.charge).not.toHaveBeenCalled();
    expect(ai.complete).not.toHaveBeenCalled();
  });
});

describe('RedditThreadsService.collect', () => {
  const run = () => ({ remaining: 10, rateLimited: false });
  const ask = { subreddit: 'litrpg', topic: 'heist books', threads: 2 };

  it('agrees on books across the top subreddit threads', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { threads, reddit } = service({ charges: [true, true] });
    const found = await threads.collect(run(), ask);
    expect(reddit.thread).toHaveBeenCalledTimes(2);
    expect(found).toEqual({
      books: [expect.objectContaining({ title: 'Azarinth Healer', threads: 2 })],
      sources: [expect.objectContaining({ id: 'abc1' }), expect.objectContaining({ id: 'abc2' })],
    });
  });

  it.each(outageCodes)('ends the collection as a failed try when extraction reports %s', async (code) => {
    const { threads, reddit, ai } = service();
    const failure = new AiError(code, 'model unavailable');
    ai.complete.mockRejectedValue(failure);
    await expect(threads.collect(run(), ask)).rejects.toBe(failure);
    expect(reddit.thread).toHaveBeenCalledOnce();
  });

  it('keeps mentions gathered before running out of daily AI calls', async () => {
    const { threads } = service({ charges: [true, false] });
    await expect(threads.collect(run(), ask)).resolves.toMatchObject({
      books: [{ title: 'Azarinth Healer' }],
      sources: [{ id: 'abc1' }],
    });
  });

  it('returns null when the cap stops a thread read, so nothing is saved', async () => {
    const { threads, reddit } = service();
    reddit.thread.mockImplementation((readRun) => {
      readRun.blockedMonth = '2026-12';
      return Promise.resolve(null);
    });
    expect(await threads.collect(run(), ask)).toBeNull();
  });

  it('reads only day-old asking posts from a subreddit, most commented first', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { threads, reddit } = service({ charges: [true, true] });
    const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const posts = [
      { ...thread, id: 'news1', title: 'New release out today', createdAt: old, commentCount: 90 },
      { ...thread, id: 'ask1', title: 'Looking for a progression series', createdAt: old, commentCount: 12 },
      { ...thread, id: 'ask2', title: 'Recommend me something like DCC', createdAt: old, commentCount: 40 },
      { ...thread, id: 'fresh', title: 'Any recommendations?', createdAt: Date.now(), commentCount: 50 },
    ];
    Object.assign(reddit, { topPosts: vi.fn(() => Promise.resolve([])), newestPosts: vi.fn(() => Promise.resolve(posts)) });
    await threads.collect(run(), { subreddit: 'litrpg', topic: 'books', threads: 2 });
    expect(reddit.thread.mock.calls.map(([, id]) => id)).toEqual(['ask2', 'ask1']);
  });
});

describe('RedditThreadsService.collect and the AI cap', () => {
  const run = () => ({ remaining: 10, rateLimited: false });

  it('spends no Reddit read when today’s AI calls are gone, however often it is asked', async () => {
    const { threads, reddit } = service({ underCap: false });
    const reads = { topPosts: vi.fn(() => Promise.resolve([])), newestPosts: vi.fn(() => Promise.resolve([])) };
    Object.assign(reddit, reads);
    for (let open = 0; open < 10; open += 1) {
      expect(await threads.collect(run(), { subreddit: 'litrpg', topic: 'books', threads: 2 })).toBeNull();
    }
    expect(reads.topPosts).not.toHaveBeenCalled();
    expect(reads.newestPosts).not.toHaveBeenCalled();
    expect(reddit.searchThreads).not.toHaveBeenCalled();
    expect(reddit.thread).not.toHaveBeenCalled();
  });
});

describe('Reddit comments kept for book records', () => {
  const wordsKey = (title: string, author: string) => `feel:thread-words:${workKey({ title, authors: [author] })}`;
  const healerKey = wordsKey('Azarinth Healer', 'Rhaegar');
  const row = (title: string, author: string, ids: string[], sentiment = 'recommend') => ({ title, author, sentiment, comments: ids });
  const from = (id: string) => ({ id, title: thread.title, subreddit: thread.subreddit, score: thread.score });
  const talk = [
    { id: 'c1', body: 'Azarinth Healer and Cradle are both great', score: 10 },
    { id: 'c2', body: 'Azarinth Healer drags in the middle', score: 4 },
    { id: 'c3', body: 'Nothing about either', score: 99 },
  ];

  it('saves the comments naming a book for that book, reading and writing once per thread', async () => {
    const { fill, reddit, ai, feelAi, store, cache, wordsSaved } = service();
    reddit.searchThreads.mockResolvedValue([thread]);
    reddit.thread.mockResolvedValue({ post: thread, comments: talk });
    ai.complete.mockResolvedValue({
      json: {
        books: [
          row('Azarinth Healer', 'Rhaegar', ['c1', 'made-up']),
          row('Azarinth Healer', 'Rhaegar', ['c2', 'c1'], 'warn'),
          row('Cradle', 'Will Wight', ['c1']),
          row('Nameless', '', ['c2']),
          row('Unclear', '???', ['c2']),
        ],
      },
    });
    await fill();
    await wordsSaved();
    expect(store.get(healerKey)).toEqual({
      comments: [
        { id: 'c1', text: talk[0].body, score: 10, thread: from('abc1'), says: 'recommend' },
        { id: 'c2', text: talk[1].body, score: 4, thread: from('abc1'), says: 'warn' },
      ],
    });
    expect(store.get(wordsKey('Cradle', 'Will Wight'))).toEqual({
      comments: [{ id: 'c1', text: talk[0].body, score: 10, thread: from('abc1'), says: 'recommend' }],
    });
    expect([...store.keys()].filter((key) => key.includes('thread-words'))).toHaveLength(2);
    expect(cache.getMany.mock.calls.filter(([, domain]) => domain === 'thread-words')).toHaveLength(1);
    expect(cache.setMany).toHaveBeenCalledTimes(1);
    expect(reddit.searchThreads).toHaveBeenCalledTimes(1);
    expect(reddit.thread).toHaveBeenCalledTimes(1);
    expect(ai.complete).toHaveBeenCalledTimes(1);
    expect(feelAi.charge).toHaveBeenCalledTimes(1);
  });

  it('adds the comments of a second thread, also when the first is still being saved', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { reddit, store, threads, wordsSaved, ai, cache } = service();
    const save = cache.setMany.getMockImplementation()!;
    cache.setMany.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return save(...args);
    });
    reddit.thread.mockImplementation((_run, id) =>
      Promise.resolve({ post: { ...thread, id }, comments: [{ id: id === 'abc1' ? 'c1' : 'c2', body: `From ${id}`, score: 3 }] }),
    );
    ai.complete.mockResolvedValue({ json: { books: [row('Azarinth Healer', 'Rhaegar', ['c1', 'c2'])] } });
    await threads.collect({ remaining: 10, rateLimited: false }, { subreddit: 'litrpg', topic: 'books', threads: 2 });
    await wordsSaved();
    expect(store.get(healerKey)).toEqual({
      comments: [
        { id: 'c1', text: 'From abc1', score: 3, thread: from('abc1'), says: 'recommend' },
        { id: 'c2', text: 'From abc2', score: 3, thread: from('abc2'), says: 'recommend' },
      ],
    });
  });

  it("does not save a search preview's snippet", async () => {
    const { fill, reddit, ai, store, wordsSaved } = service({ searchUrl, results: previews, charges: Array<boolean>(4).fill(true) });
    reddit.enabled = false;
    ai.complete.mockResolvedValue({ json: { books: [row('Azarinth Healer', 'Rhaegar', ['preview'])] } });
    await fill();
    await wordsSaved();
    expect(store.get(savedKey)).toMatchObject({ books: [{ title: 'Azarinth Healer' }] });
    expect(store.has(healerKey)).toBe(false);
  });

  it.each(['read', 'save'] as const)('warns once, without the comment, when the %s fails, and still gives the thread books', async (step) => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { fill, cache, reddit, store, wordsSaved } = service();
    reddit.searchThreads.mockResolvedValue([thread]);
    const failure = Object.assign(new Error(`Failed query, params: ${comments[0].body}`), { name: 'DrizzleQueryError' });
    const read = cache.getMany.getMockImplementation()!;
    if (step === 'save') cache.setMany.mockRejectedValue(failure);
    else cache.getMany.mockImplementation((kind, domain, keys) => (domain === 'thread-words' ? Promise.reject(failure) : read(kind, domain, keys)));
    await fill();
    await wordsSaved();
    expect(store.get(savedKey)).toMatchObject({ degraded: false, books: [{ title: 'Azarinth Healer' }] });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^\[discover\.thread_words_save\] \[fail\] threadId=abc1 .*errorClass=DrizzleQueryError /),
    );
    expect(warn.mock.calls[0][0]).not.toContain(comments[0].body);
  });

  it('does not wait for the save', async () => {
    const { fill, cache, store } = service();
    cache.setMany.mockReturnValue(new Promise<void>(() => undefined));
    await fill();
    expect(store.get(savedKey)).toMatchObject({ books: [{ title: 'Azarinth Healer' }] });
  });
});
