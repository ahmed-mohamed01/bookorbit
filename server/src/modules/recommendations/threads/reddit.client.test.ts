import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { safeFetch } from '../../../common/utils/safe-fetch';
import { RedditClient, REDDIT_READS_PER_RUN, type RedditReadRun } from './reddit.client';

vi.mock('../../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

const key = 'test-secret-key';
const december = '2026-12';
const january = '2027-01';
const safeFetchMock = vi.mocked(safeFetch);
const post = { id: 'abc9', title: 'Fantasy books', subreddit: 'Fantasy', upvotes: 42, created_utc: 123 };

function run(remaining = REDDIT_READS_PER_RUN): RedditReadRun {
  return { remaining, rateLimited: false };
}

function setup(cap = 1000, redditApisKey: string | null = key) {
  const rows = new Map<string, { reads: number; stopped: 'credit' | null }>();
  const repository = {
    get: vi.fn((month: string) => Promise.resolve(rows.get(month) ?? { reads: 0, stopped: null })),
    reserve: vi.fn((month: string, monthlyCap: number) => {
      const row = rows.get(month) ?? { reads: 0, stopped: null };
      if (row.stopped || row.reads >= monthlyCap) return Promise.resolve(false);
      rows.set(month, { ...row, reads: row.reads + 1 });
      return Promise.resolve(true);
    }),
    reserveReview: vi.fn((month: string, total: number, review: number, _day?: unknown, _work?: unknown, backgroundCap?: number) => {
      const current = rows.get(month) ?? { reads: 0, stopped: null };
      const key = `reviews:${month}`;
      const reviewRow = rows.get(key) ?? { reads: 0, stopped: null };
      if (current.stopped || current.reads >= total) return Promise.resolve('month');
      if (reviewRow.reads >= review) return Promise.resolve('reviews');
      if (backgroundCap !== undefined && reviewRow.reads >= backgroundCap) return Promise.resolve('background');
      rows.set(month, { ...current, reads: current.reads + 1 });
      rows.set(key, { ...reviewRow, reads: reviewRow.reads + 1 });
      return Promise.resolve('reserved');
    }),
    stopForCredit: vi.fn((month: string) => {
      const row = rows.get(month);
      if (row) row.stopped = 'credit';
      return Promise.resolve();
    }),
  };
  const settings = { read: vi.fn().mockResolvedValue({ redditReadsPerMonth: null }) };
  const client = new RedditClient({ redditApisKey, redditMonthlyReads: cap }, repository as never, settings as never);
  return { client, repository, rows, settings };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
  safeFetchMock.mockReset().mockImplementation(() => Promise.resolve(Response.json({ posts: [post], after: null })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Reddit API transport', () => {
  it('builds authenticated GETs with encoded query parameters and validates the post shape', async () => {
    const { client, repository } = setup();
    const query = '"Books & magic" #?';
    const result = await client.searchThreads(run(), query, 6, 'Fantasy');
    const [rawUrl, init] = safeFetchMock.mock.calls[0];
    const url = new URL(rawUrl);
    expect(url.origin + url.pathname).toBe('https://api.redditapis.com/api/reddit/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: query, limit: '6', subreddit: 'Fantasy' });
    expect(init).toMatchObject({
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
    expect(rawUrl).not.toContain(key);
    expect(repository.reserve.mock.invocationCallOrder[0]).toBeLessThan(safeFetchMock.mock.invocationCallOrder[0]);
    expect(result).toEqual([{ id: 'abc9', title: 'Fantasy books', body: '', score: 42, subreddit: 'Fantasy', createdAt: 123_000 }]);
  });

  it.each(['../abc', 'a/b', 'Abc', 'a%2Fb', 'a'.repeat(17)])('rejects invalid thread IDs before reserving a read', async (id) => {
    const { client, repository } = setup();
    await expect(client.thread(run(), id)).rejects.toThrow('Invalid Reddit thread ID');
    expect(repository.reserve).not.toHaveBeenCalled();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid subreddit names and skips all paid reads for an unset key', async () => {
    const { client, repository } = setup(1000, null);
    await expect(client.searchThreads(run(), 'books', 10, 'books&foo=1')).rejects.toThrow('Invalid subreddit name');
    expect(await client.searchThreads(run(), 'books')).toBeNull();
    expect(await client.thread(run(), 'abc9')).toBeNull();
    expect(repository.reserve).not.toHaveBeenCalled();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('fetches a full post and flattens replies while skipping more, deleted and mod entries', async () => {
    const { client } = setup();
    const comment = (id: string, body: string, score: unknown, extra: object = {}) => ({ kind: 't1', data: { id, body, score, ...extra } });
    const replies = (children: unknown[]) => ({ kind: 'Listing', data: { children } });
    const nested = comment('child', 'A nested comment', 9);
    safeFetchMock.mockResolvedValueOnce(
      Response.json({
        post: { ...post, text: 'Full text' },
        comments: [
          comment('parent', 'Parent comment', 4, { replies: replies([nested, comment('deleted', '[deleted]', 100)]) }),
          { ...comment('ignored', 'A more placeholder', 100), kind: 'more' },
          comment('removed', '[removed]', 100),
          comment('sticky', 'Moderator message', 100, { stickied: true }),
          comment('mod', 'Moderator message', 100, { distinguished: 'moderator' }),
          comment('bad/id', 'Invalid ID', 100),
          comment('long', 'x'.repeat(800), 'bad score'),
        ],
      }),
    );
    expect(await client.thread(run(), 'abc9')).toMatchObject({
      post: { body: 'Full text' },
      comments: [
        { id: 'child', body: 'A nested comment', score: 9 },
        { id: 'parent', body: 'Parent comment', score: 4 },
        { id: 'long', body: 'x'.repeat(500), score: 0 },
      ],
    });
    expect(safeFetchMock).toHaveBeenCalledWith('https://api.redditapis.com/api/reddit/post/abc9/comments', expect.anything());
  });

  it.each([
    ['missing', () => new Response(null, { status: 404 }), 'gone'],
    ['gone', () => new Response(null, { status: 410 }), 'gone'],
    ['adult', () => Response.json({ post: { ...post, over_18: true }, comments: [] }), 'gone'],
    ['removed', () => Response.json({ post: { ...post, removed_by_category: 'moderator' }, comments: [] }), 'gone'],
    ['invalid response', () => Response.json({ post }), null],
  ])('classifies a %s thread response after reserving the read', async (_name, response, expected) => {
    const { client, repository } = setup();
    safeFetchMock.mockResolvedValueOnce(response());
    expect(await client.thread(run(), post.id)).toBe(expected);
    expect(repository.reserve.mock.invocationCallOrder[0]).toBeLessThan(safeFetchMock.mock.invocationCallOrder[0]);
  });
});

describe('Reddit paid read limits', () => {
  it.each([
    [1_000, 599, true],
    [1_000, 600, false],
    [370, 59, true],
    [370, 60, false],
    [307, 6, false],
    [306, 5, true],
    [300, 0, false],
    [299, 0, false],
  ])('with a %i monthly cap and %i used review reads allows background reads: %s', async (cap, used, allowed) => {
    const { client, rows } = setup(cap);
    rows.set(december, { reads: used, stopped: null });
    rows.set(`reviews:${december}`, { reads: used, stopped: null });
    const result = await client.searchThreads({ ...run(), reviews: true, backgroundReview: true }, 'book opinions');
    expect(result !== null).toBe(allowed);
    expect(safeFetchMock).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it('lets two background clients contend for the last read and leaves the reserve available to opens', async () => {
    const { client, rows, repository, settings } = setup(1_000);
    const other = new RedditClient({ redditApisKey: key, redditMonthlyReads: 1_000 }, repository as never, settings as never);
    const opened = new RedditClient({ redditApisKey: key, redditMonthlyReads: 1_000 }, repository as never, settings as never);
    rows.set(december, { reads: 899, stopped: null });
    rows.set(`reviews:${december}`, { reads: 599, stopped: null });
    const runs = [client, other].map((item) => item.searchThreads({ ...run(), reviews: true, backgroundReview: true }, 'book opinions'));
    expect((await Promise.all(runs)).filter(Boolean)).toHaveLength(1);
    expect(await client.status()).toMatchObject({ reads: 900, reviewReads: 600 });
    expect(await opened.searchThreads({ ...run(), reviews: true }, 'another book')).toHaveLength(1);
    expect(await client.status()).toMatchObject({ reads: 901, reviewReads: 601 });
  });

  it('reserves the review allowance with the monthly total, leaving 300 for other reads', async () => {
    const { client, repository } = setup(301);
    const reviews: RedditReadRun = { ...run(3), reviews: true };
    const work = (async () => {
      expect(await client.searchThreads(reviews, 'book opinions')).toHaveLength(1);
      expect(await client.searchThreads(reviews, 'book opinions')).toBeNull();
      expect(await client.searchThreads(run(), 'other books')).toHaveLength(1);
    })();
    await vi.runAllTimersAsync();
    await work;
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
    expect(repository.reserveReview.mock.calls).toEqual([
      [december, 301, 1, undefined, undefined, undefined],
      [december, 301, 1, undefined, undefined, undefined],
    ]);
    expect(repository.reserve.mock.calls).toEqual([[december, 301]]);
    expect(await client.status()).toMatchObject({ reads: 2, cap: 301, reviewReads: 1, reviewCap: 1 });
  });

  it('does not increment the review counter when the month is full', async () => {
    const { client, rows } = setup(301);
    rows.set(december, { reads: 301, stopped: null });
    expect(await client.searchThreads({ ...run(), reviews: true }, 'book opinions')).toBeNull();
    expect(safeFetchMock).not.toHaveBeenCalled();
    expect(await client.status()).toMatchObject({ reads: 301, reviewReads: 0 });
  });

  it('counts only the request sent when two clients contend for the final read', async () => {
    const { client, rows, repository, settings } = setup(302);
    const other = new RedditClient({ redditApisKey: key, redditMonthlyReads: 302 }, repository as never, settings as never);
    rows.set(december, { reads: 301, stopped: null });
    const outcomes = await Promise.all([client, other].map((item) => item.searchThreads({ ...run(), reviews: true }, 'book opinions')));
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(safeFetchMock).toHaveBeenCalledOnce();
    expect(await client.status()).toMatchObject({ reads: 302, reviewReads: 1 });
  });

  it('applies cap edits to new runs but keeps a credit stop through an increase', async () => {
    const { client, settings } = setup();
    const work = (async () => {
      expect(await client.searchThreads(run(), 'books')).toHaveLength(1);
      settings.read.mockResolvedValue({ redditReadsPerMonth: 1 });
      const blocked = run();
      expect(await client.searchThreads(blocked, 'books')).toBeNull();
      expect(await client.status()).toMatchObject({ cap: 1, stopped: 'cap' });
      settings.read.mockResolvedValue({ redditReadsPerMonth: 2 });
      expect(await client.searchThreads(blocked, 'books')).toBeNull();
      safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 402 }));
      expect(await client.searchThreads(run(), 'books')).toBeNull();
      settings.read.mockResolvedValue({ redditReadsPerMonth: 100 });
      expect(await client.searchThreads(run(), 'books')).toBeNull();
      expect(await client.status()).toMatchObject({ cap: 100, reads: 2, stopped: 'credit' });
    })();
    await vi.runAllTimersAsync();
    await work;
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails closed on a settings read failure and applies a saved zero', async () => {
    const { client, settings } = setup();
    settings.read.mockRejectedValueOnce(new Error('store unavailable'));
    const work = (async () => {
      expect(await client.searchThreads(run(), 'books')).toBeNull();
      settings.read.mockResolvedValue({ redditReadsPerMonth: 0 });
      expect(await client.searchThreads(run(), 'books')).toBeNull();
      expect(await client.status()).toMatchObject({ reads: 0, cap: 0, stopped: 'cap' });
    })();
    await vi.runAllTimersAsync();
    await work;
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('charges at most three club reads to the same cap and keeps the full bounded post text', async () => {
    const { client, repository } = setup(10);
    const club: RedditReadRun = { ...run(3), priority: 'club' };
    const text = 'a'.repeat(11_900) + 'A pick near the end';
    safeFetchMock.mockImplementation((url) =>
      Promise.resolve(
        url.includes('/comments') ? Response.json({ post: { ...post, text, stickied: true }, comments: [] }) : Response.json({ posts: [post] }),
      ),
    );
    const work = (async () => {
      await client.searchThreads(club, 'books');
      const full = await client.thread(club, post.id, 0);
      await client.thread(club, post.id, 0);
      expect(await client.thread(club, post.id, 0)).toBeNull();
      return full;
    })();
    await vi.runAllTimersAsync();
    expect(await work).toMatchObject({ post: { body: text } });
    expect(repository.reserve).toHaveBeenCalledTimes(3);
    expect(safeFetchMock).toHaveBeenCalledTimes(3);
    expect((await client.status()).reads).toBe(3);
  });

  it('does not retry a club search or bypass the shared monthly cap', async () => {
    const first = setup(1);
    const club: RedditReadRun = { ...run(3), priority: 'club' };
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await first.client.searchThreads(club, 'books')).toBeNull();
    expect(safeFetchMock).toHaveBeenCalledOnce();
    const after = first.client.searchThreads({ ...club }, 'books');
    await vi.runAllTimersAsync();
    expect(await after).toBeNull();
    expect(safeFetchMock).toHaveBeenCalledOnce();
  });

  it('counts 5xx retries and refuses to send a retry when the cap is already spent', async () => {
    const { client, repository } = setup(3);
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const work = client.searchThreads(run(), 'books');
    await vi.runAllTimersAsync();
    expect(await work).toHaveLength(1);
    expect(repository.reserve.mock.calls).toEqual([
      [december, 3],
      [december, 3],
    ]);
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const last = client.searchThreads(run(), 'books');
    await vi.runAllTimersAsync();
    expect(await last).toBeNull();
    expect(safeFetchMock).toHaveBeenCalledTimes(3);
    expect(await client.status()).toEqual({ enabled: true, month: december, reads: 3, cap: 3, reviewReads: 0, reviewCap: 0, stopped: 'cap' });
  });

  it('marks a 402 in the database and lets other runs resume in the next UTC month', async () => {
    const { client, repository, settings } = setup();
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 402 }));
    const currentRun = run();
    expect(await client.searchThreads(currentRun, 'books')).toBeNull();
    expect(repository.stopForCredit).toHaveBeenCalledExactlyOnceWith(december);
    const restarted = new RedditClient({ redditApisKey: key, redditMonthlyReads: 1000 }, repository as never, settings as never);
    expect(await restarted.searchThreads(run(), 'other books')).toBeNull();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    expect(await restarted.status()).toMatchObject({ month: december, reads: 1, stopped: 'credit' });
    vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    expect(await client.status()).toMatchObject({ month: january, reads: 0, stopped: null });
    expect(await client.searchThreads(currentRun, 'books')).toHaveLength(1);
    expect(await client.status()).toMatchObject({ month: january, reads: 1 });
  });

  it('backs off on 429 only for this run', async () => {
    const { client, repository } = setup();
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    const currentRun = run();
    expect(await client.searchThreads(currentRun, 'books')).toBeNull();
    expect(await client.thread(currentRun, 'abc9')).toBeNull();
    expect(repository.stopForCredit).not.toHaveBeenCalled();
    expect(await client.status()).toMatchObject({ reads: 1, stopped: null });
    const next = client.searchThreads(run(), 'books');
    await vi.runAllTimersAsync();
    expect(await next).toHaveLength(1);
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares the per-run budget across searches, comment requests and retries', async () => {
    const { client, repository } = setup();
    const currentRun = run();
    const work = (async () => {
      await client.searchThreads(currentRun, 'books');
      for (let attempt = 0; attempt < REDDIT_READS_PER_RUN; attempt++) await client.thread(currentRun, 'abc9');
    })();
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await vi.runAllTimersAsync();
    await work;
    expect(safeFetchMock).toHaveBeenCalledTimes(REDDIT_READS_PER_RUN);
    expect(repository.reserve).toHaveBeenCalledTimes(REDDIT_READS_PER_RUN);
    expect(currentRun.remaining).toBe(0);
  });

  it.each([402, 404, 429, 500])('logs a structured failure for HTTP %s without the response body', async (status) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = setup();
    safeFetchMock.mockResolvedValueOnce(new Response(key, { status }));
    const work = client.searchThreads(run(1), 'books');
    await vi.runAllTimersAsync();
    expect(await work).toBeNull();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.reddit_read] [fail] month=${december} durationMs=0 status=${status} errorClass=HttpError error="HTTP ${status}" - reddit read failed`,
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(key);
  });

  it('logs sanitized transport errors without the key, query or headers in any log call', async () => {
    const logs = (['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    const { client } = setup();
    const query = 'private reading query';
    safeFetchMock.mockImplementationOnce((url) =>
      Promise.reject(new TypeError(`Socket "closed"\nfor ${url}\nAuthorization: Bearer ${key}\nAccept: application/json`)),
    );
    expect(await client.searchThreads(run(), query)).toBeNull();
    expect(Logger.prototype.warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.reddit_read] [fail] month=${december} durationMs=0 status=unknown errorClass=TypeError error="Socket \\"closed\\"" - reddit read failed`,
    );
    const logCalls = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
    for (const privateValue of [key, query, new URLSearchParams({ q: query }).toString(), 'Authorization', 'application/json']) {
      expect(logCalls).not.toContain(privateValue);
    }
  });

  it('redacts credentials and raw queries embedded in the error message itself', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = setup();
    const query = 'What should I read?';
    safeFetchMock.mockRejectedValueOnce(new Error(`Connection failed for ${key} on\t${query}`));
    expect(await client.searchThreads(run(), query)).toBeNull();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.reddit_read] [fail] month=${december} durationMs=0 status=unknown errorClass=Error error="Connection failed for [redacted] on [redacted]" - reddit read failed`,
    );
  });
});
