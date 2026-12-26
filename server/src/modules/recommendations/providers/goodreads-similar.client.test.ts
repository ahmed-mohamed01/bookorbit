import { GOODREADS_REQUEST_SPACING_MS } from '../lists/list.config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { GoodreadsBudget } from '../lists/goodreads-budget';
import { GoodreadsRobots } from '../lists/goodreads-robots';
import { GOODREADS_PAGE_MAX_CHARACTERS } from '../lists/list.config';
import { GoodreadsSimilarClient, GoodreadsSimilarService } from './goodreads-similar.client';

function setup() {
  let now = Date.now();
  const clock = {
    now: () => now,
    sleep: vi.fn((ms: number) => {
      now += ms;
      return Promise.resolve();
    }),
  };
  const budget = new GoodreadsBudget(clock);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  fetch.mockResolvedValueOnce(new Response('User-agent: *\nDisallow: /search'));
  return { fetch, budget, clock, client: new GoodreadsSimilarClient(budget, new GoodreadsRobots(budget)) };
}

function fixture(page: 'book' | 'similar'): Response {
  return new Response(readFileSync(resolve(__dirname, `__fixtures__/goodreads-${page}-way-of-kings.html`), 'utf-8'));
}

describe('Goodreads similar', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads both real pages within the shared budget, skips the seed and keeps source order', async () => {
    const { fetch, clock, client } = setup();
    fetch.mockResolvedValueOnce(fixture('book')).mockResolvedValueOnce(fixture('similar'));
    const work = await client.workId('7235533');
    expect(work).toBe('8134945');
    const books = await client.similar(work);
    expect(books.length).toBeGreaterThanOrEqual(20);
    expect(books[0]).toEqual({ title: 'Red Rising', authors: ['Pierce Brown'], seriesName: 'Red Rising Saga', seriesIndex: '1' });
    expect(books.map(({ title }) => title)).not.toContain('The Way of Kings');
    expect(fetch.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      'https://www.goodreads.com/robots.txt',
      'https://www.goodreads.com/book/show/7235533',
      'https://www.goodreads.com/book/similar/8134945',
    ]);
    expect(clock.sleep.mock.calls).toEqual([[GOODREADS_REQUEST_SPACING_MS], [GOODREADS_REQUEST_SPACING_MS]]);
    // Goodreads challenges a borrowed browser name from a server, so every page asks under BookOrbit's own.
    for (const [, init] of fetch.mock.calls) expect(new Headers((init as RequestInit | undefined)?.headers).get('User-Agent')).toBe('BookOrbit');
  });

  it('returns an empty list for a redirect to a book without fetching the destination', async () => {
    const { fetch, client } = setup();
    fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: '/book/show/7235533' } }));
    await expect(client.similar('8134945')).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([202, 403, 429, 503, 200])('stops the shared budget for a refusal with status %i', async (status) => {
    const { fetch, budget, clock, client } = setup();
    fetch.mockResolvedValueOnce(new Response(status === 200 ? '<div id="challenge-container"></div>' : null, { status }));
    await expect(client.workId('7235533')).rejects.toThrow('refused');
    expect(budget.state().stoppedUntil).toBe(clock.now() + 86400000);
    await expect(client.similar('8134945')).rejects.toThrow('paused');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('honors robots rules and rejects an oversized stream', async () => {
    const { fetch, client } = setup();
    fetch.mockReset().mockResolvedValueOnce(new Response('User-agent: *\nDisallow: /book/show'));
    await expect(client.workId('7235533')).rejects.toThrow('disallows');
    fetch.mockResolvedValueOnce(new Response(new Uint8Array(GOODREADS_PAGE_MAX_CHARACTERS + 1)));
    await expect(client.similar('8134945')).rejects.toThrow('size limit');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('caches work IDs and lists, including empty lists, for 30 days and retries failures', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const workId = vi.fn().mockResolvedValue('8134945');
    const similar = vi.fn().mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue([]);
    const cache = new MemoryDiscoverCache();
    const fill = new GoodreadsSimilarService(cache, { workId, similar }, undefined, true);
    const offline = new GoodreadsSimilarService(cache);
    expect(await fill.forSeeds(['1'])).toEqual(new Map());
    expect(await fill.forSeeds(['1', '2'])).toEqual(
      new Map([
        ['1', []],
        ['2', []],
      ]),
    );
    expect(workId.mock.calls).toEqual([['1'], ['2']]);
    expect(similar.mock.calls).toEqual([['8134945'], ['8134945']]);
    vi.setSystemTime(Date.now() + 29 * 86400000);
    expect((await offline.forSeeds(['1', '2'])).size).toBe(2);
    vi.setSystemTime(Date.now() + 86400000);
    expect((await offline.forSeeds(['1', '2'])).size).toBe(0);
  });

  it('keeps its saved answers when only the Audible cache version is raised', async () => {
    const cache = new MemoryDiscoverCache();
    await cache.set('goodreads-work', 'www.goodreads.com', '1@2', '8134945');
    await cache.set('goodreads-similar', 'www.goodreads.com', '8134945@2', []);
    expect(await new GoodreadsSimilarService(cache).forSeeds(['1'])).toEqual(new Map([['1', []]]));
  });

  it('returns immediately while a server request is still pending', async () => {
    const pending = Promise.withResolvers<string>();
    const workId = vi.fn(() => pending.promise);
    const similar = vi.fn().mockResolvedValue([]);
    const client = new GoodreadsSimilarService(new MemoryDiscoverCache(), { workId, similar });
    expect(await client.forSeeds(['1'])).toEqual(new Map());
    expect(workId).toHaveBeenCalledExactlyOnceWith('1');
    expect(await client.forSeeds(['1'])).toEqual(new Map());
    expect(workId).toHaveBeenCalledTimes(1);
    pending.resolve('8134945');
    await vi.waitFor(async () => expect(await client.forSeeds(['1'])).toEqual(new Map([['1', []]])));
  });
});
