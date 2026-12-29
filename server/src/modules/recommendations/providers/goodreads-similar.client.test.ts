import { GOODREADS_REQUEST_SPACING_MS } from '../lists/list.config';
import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { GoodreadsBudget } from '../lists/goodreads-budget';
import { GoodreadsRobots } from '../lists/goodreads-robots';
import { GOODREADS_PAGE_MAX_CHARACTERS } from '../lists/list.config';
import { saveBookPage, savedBookPages } from './goodreads-book-page';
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

const pageWith = (workId: (id: string) => Promise<string>) => async (id: string) => ({ workId: await workId(id), genres: [], reviews: [] });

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

  it('reads the genres and reviews of the same page, once for two jobs that ask together', async () => {
    const { fetch, client } = setup();
    fetch.mockResolvedValueOnce(fixture('book'));
    const [page, same] = await Promise.all([client.bookPage('7235533'), client.bookPage('7235533')]);
    expect(page.workId).toBe('8134945');
    expect(page.genres[0]).toBe('Fantasy');
    expect(page.reviews.length).toBeGreaterThan(0);
    expect(same).toBe(page);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('asks again for a page whose request failed', async () => {
    const { fetch, client } = setup();
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(fixture('book'));
    await expect(client.bookPage('7235533')).rejects.toThrow('unavailable');
    expect((await client.bookPage('7235533')).workId).toBe('8134945');
  });

  it('saves the work ID, genres and reviews of one download', async () => {
    const page = { workId: '8134945', genres: ['Fantasy'], reviews: [{ id: 'r', text: 'An opinion', rating: 5, likes: 1 }] };
    const bookPage = vi.fn().mockResolvedValue(page);
    const cache = new MemoryDiscoverCache();
    const service = new GoodreadsSimilarService(cache, { bookPage, similar: vi.fn().mockResolvedValue([]) }, undefined, true);
    expect(await service.forSeeds(['1'])).toEqual(new Map([['1', []]]));
    expect(bookPage).toHaveBeenCalledExactlyOnceWith('1');
    expect((await savedBookPages(cache, ['1'])).get('1')).toMatchObject({ genres: page.genres, reviews: page.reviews });
  });

  it('downloads no page the reviews job saved after this job started', async () => {
    const cache = new MemoryDiscoverCache();
    const bookPage = vi.fn(async () => {
      await saveBookPage(cache, '2', { workId: '22', genres: [], reviews: [] });
      return { workId: '11', genres: [], reviews: [] };
    });
    const similar = vi.fn().mockResolvedValue([]);
    await new GoodreadsSimilarService(cache, { bookPage, similar }, undefined, true).forSeeds(['1', '2']);
    expect(bookPage.mock.calls).toEqual([['1']]);
    expect(similar.mock.calls).toEqual([['11'], ['22']]);
  });

  it('gives the work ID of a page it could not read otherwise, saves no page row and warns once', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { fetch, client } = setup();
      fetch.mockResolvedValueOnce(new Response('{"__typename":"Work","id":"kca://work/1","legacyId":42}')).mockResolvedValueOnce(fixture('similar'));
      const cache = new MemoryDiscoverCache();
      const found = await new GoodreadsSimilarService(cache, client, undefined, true).forSeeds(['1']);
      expect(found.get('1')?.length).toBeGreaterThan(0);
      expect((await savedBookPages(cache, ['1'])).size).toBe(0);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[discover\.goodreads_page\] \[fail\] bookId=1 /));
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the work ID, but not the reviews, when Goodreads sends another book', async () => {
    const { fetch, client } = setup();
    fetch
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location: '/book/show/7235533-the-way-of-kings' } }))
      .mockResolvedValueOnce(fixture('book'));
    expect(await client.bookPage('99')).toEqual({ workId: '8134945', genres: [], reviews: [], problem: 'other book' });
  });

  it.each([
    ['gone', () => Promise.resolve(new Response(null, { status: 404 })), 'lookup'],
    ['gone', () => Promise.resolve(new Response(null, { status: 410 })), 'lookup'],
    [undefined, () => Promise.resolve(new Response(null, { status: 302, headers: { Location: '/user/sign_in' } })), 'lookup'],
    [undefined, () => Promise.resolve(new Response(null, { status: 302, headers: { Location: 'https://example.com/book/show/1' } })), 'lookup'],
    ['failed', () => Promise.reject(new DOMException('timed out', 'TimeoutError')), 'source'],
    [undefined, () => Promise.resolve(new Response(null, { status: 400 })), 'lookup'],
    ['failed', () => Promise.resolve(new Response(null, { status: 500 })), 'source'],
    [undefined, () => Promise.resolve(new Response(null, { status: 503 })), 'source'],
    [undefined, () => Promise.resolve(new Response(new Uint8Array(GOODREADS_PAGE_MAX_CHARACTERS + 1))), 'lookup'],
  ])('tells a failure of kind %s apart', async (reason, answer, scope) => {
    const { fetch, client } = setup();
    fetch.mockImplementationOnce(answer);
    const error = await client.bookPage('1').catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: 'DiscoverSourceError', scope });
    expect((error as { reason?: string }).reason).toBe(reason);
  });

  it('says so, without a warning, when the budget lets no request out', async () => {
    const { fetch, budget, client } = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      budget.stop();
      await expect(client.bookPage('1')).rejects.toMatchObject({ scope: 'source', throttled: true, reason: 'not sent' });
      expect(fetch).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the reviews of a page without a work ID, and goes on with the next book', async () => {
    const cache = new MemoryDiscoverCache();
    const bookPage = vi.fn((id: string) => Promise.resolve({ workId: id === '1' ? null : '22', genres: [], reviews: [] }));
    const service = new GoodreadsSimilarService(cache, { bookPage, similar: vi.fn().mockResolvedValue([]) }, undefined, true);
    expect([...(await service.forSeeds(['1', '2'])).keys()]).toEqual(['2']);
    expect((await savedBookPages(cache, ['1'])).has('1')).toBe(true);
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
    const fill = new GoodreadsSimilarService(cache, { bookPage: pageWith(workId), similar }, undefined, true);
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
    const client = new GoodreadsSimilarService(new MemoryDiscoverCache(), { bookPage: pageWith(workId), similar });
    expect(await client.forSeeds(['1'])).toEqual(new Map());
    await vi.waitFor(() => expect(workId).toHaveBeenCalledExactlyOnceWith('1'));
    expect(await client.forSeeds(['1'])).toEqual(new Map());
    expect(workId).toHaveBeenCalledTimes(1);
    pending.resolve('8134945');
    await vi.waitFor(async () => expect(await client.forSeeds(['1'])).toEqual(new Map([['1', []]])));
  });
});
