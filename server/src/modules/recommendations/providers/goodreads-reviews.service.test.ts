import { MetadataProviderKey } from '@bookorbit/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProviderThrottleTracker } from '../../metadata-fetch/provider-throttle.tracker';
import { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { MemoryDiscoverCache } from '../discover-cache';
import { GoodreadsRobots } from '../lists/goodreads-robots';
import { LIST_USER_AGENT } from '../lists/list.config';
import type { WantedBook } from '../reviews/review-wanted.repository';
import { workKey } from '../pipeline/work-identity';
import * as bookPage from './goodreads-book-page';
import { GoodreadsReviewsService } from './goodreads-reviews.service';
import { GoodreadsSimilarClient } from './goodreads-similar.client';

const GAP = 25_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date('2026-12-30T12:00:00Z');
const opened = { title: 'The Amber Lantern', author: 'A. Writer' };
const key = workKey({ title: opened.title, authors: [opened.author] });
const wantedBook = (bookId: number, group: WantedBook['group'] = 2): WantedBook => ({
  bookId,
  group,
  title: `Lantern ${bookId}`,
  authors: ['A. Writer'],
  genres: [],
  goodreadsId: String(bookId),
  description: null,
  seriesName: null,
  isbn13: null,
  audibleId: null,
});
const page = (id: number) =>
  new Response(
    `<script id="__NEXT_DATA__">${JSON.stringify({
      props: {
        pageProps: {
          apolloState: {
            ROOT_QUERY: { getBook: { __ref: 'Book:id' } },
            'Book:id': { __typename: 'Book', legacyId: id },
            Review: {
              __typename: 'Review',
              id: 'r',
              text: 'I enjoyed the steady pace of this story and the quiet ending where the characters finally understood each other.',
              rating: 4,
            },
          },
        },
      },
    })}</script>`,
  );

class CopyingCache extends MemoryDiscoverCache {
  override async get<T>(...args: Parameters<MemoryDiscoverCache['get']>): Promise<T | undefined> {
    return structuredClone(await super.get<T>(...args));
  }

  override set(...[kind, domain, key, value]: Parameters<MemoryDiscoverCache['set']>): Promise<void> {
    return super.set(kind, domain, key, structuredClone(value));
  }
}

function setup() {
  const cache = Object.assign(new CopyingCache(), {
    claimLease: vi.fn((_kind, _domain, key: string, at: Date, until: Date) => {
      if ((leases.get(key) ?? 0) > at.getTime()) return Promise.resolve(false);
      leases.set(key, until.getTime());
      return Promise.resolve(true);
    }),
    releaseLease: vi.fn((_kind, _domain, key: string, held: Date, next: Date) => {
      if (leases.get(key) === held.getTime()) leases.set(key, next.getTime());
      return Promise.resolve();
    }),
  });
  const leases = new Map<string, number>();
  const budget = {
    run: vi.fn(() => Promise.reject(new Error('Discover budget stopped'))),
    stop: vi.fn(),
  };
  const client = new GoodreadsSimilarClient(budget as never, new GoodreadsRobots(budget as never));
  const throttle = new ProviderThrottleTracker();
  const options = {
    enabled: vi.fn(() => Promise.resolve(true)),
    on: vi.fn(() => Promise.resolve(true)),
    background: vi.fn(() => Promise.resolve(true)),
    wanted: { goodreadsNext: vi.fn(() => Promise.resolve([wantedBook(1), wantedBook(2), wantedBook(3, 6), wantedBook(4, 5)])) },
    metadataBusy: vi.fn(() => Promise.resolve(false)),
    lastMetadataPage: vi.fn(() => Promise.resolve({ at: 0 })),
    listId: vi.fn((): Promise<string | null> => Promise.resolve(null)),
  };
  const provider = vi.spyOn(GoodreadsProvider.prototype, 'fetchHtml').mockRejectedValue(new Error('wrong client'));
  const replies: (Response | Error)[] = [];
  const requested: { path: string; at: number; agent: string | null }[] = [];
  const fetch = vi.fn((url: string | URL, init: RequestInit) => {
    const path = new URL(url).pathname;
    requested.push({ path, at: Date.now(), agent: new Headers(init.headers).get('user-agent') });
    const response = replies.shift();
    if (response instanceof Error) return Promise.reject(response);
    return Promise.resolve(response ?? (path === '/robots.txt' ? new Response('User-agent: *\nAllow: /') : page(Number(path.split('/').at(-1)))));
  });
  vi.stubGlobal('fetch', fetch);
  const create = (tracker = throttle) => new GoodreadsReviewsService(cache, client, tracker, options);
  const service = create();
  const next = async (worker = service) => {
    const [result] = await Promise.all([worker.fetchNext(), vi.runAllTimersAsync()]);
    return result;
  };
  return { cache, budget, options, create, service, next, fetch, replies, requested, provider, throttle, client };
}

describe('Goodreads reader review fill', () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(now));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the list identity for every call while the Discover budget is stopped', async () => {
    const { next, budget, provider, requested, client } = setup();
    expect(await next()).toMatchObject({ bookId: 1, goodreadsId: '1', outcome: 'saved', statuses: [200, 200] });
    expect(requested.map(({ path, agent }) => [path, agent])).toEqual([
      ['/robots.txt', LIST_USER_AGENT],
      ['/book/show/1', LIST_USER_AGENT],
    ]);
    expect(budget.run).not.toHaveBeenCalled();
    expect(budget.stop).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    await expect(client.similar('1')).rejects.toThrow();
    expect(budget.run).toHaveBeenCalledTimes(1);
    expect(requested).toHaveLength(2);
  });

  it('keeps every transient status and uses the metadata backoffs', async () => {
    const { next, replies, requested } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response('', { status: 503 }), new Response('', { status: 425 }), page(1));
    expect(await next()).toMatchObject({ outcome: 'saved', statuses: [200, 503, 425, 200] });
    expect(requested[2].at - requested[1].at).toBe(1_200);
    expect(requested[3].at - requested[2].at).toBe(2_500);
  });

  it.each([
    [202, '', 'challenge'],
    [200, '<div id="challenge-container">', 'challenge'],
    [503, '<div id="challenge-container">', 'challenge'],
    [401, '', 'refused'],
    [403, '', 'refused'],
    [429, '', 'too many requests'],
  ])('stops immediately for status %i and persists the reason', async (status, body, reason) => {
    const { next, create, replies, fetch, throttle, service } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response(body, { status }));
    expect(await next()).toMatchObject({ outcome: 'stopped', statuses: [200, status] });
    expect(await service.stopStatus()).toMatchObject({ lastStop: { status, reason }, off: false });
    expect(throttle.isThrottled(MetadataProviderKey.GOODREADS)).toBe(true);
    await next(create());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('waits for the longer cooldown and requires an explicit restart after two stops', async () => {
    const { next, create, replies, throttle, requested } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response('', { status: 403, headers: { 'Retry-After': '7200' } }));
    await next();
    vi.setSystemTime(Date.now() + HOUR);
    const restarted = create();
    await next(restarted);
    expect(requested).toHaveLength(2);
    vi.setSystemTime(Date.now() + HOUR);
    replies.push(new Response('User-agent: *\nAllow: /'), new Response('', { status: 429 }));
    expect(await next(restarted)).toMatchObject({ outcome: 'stopped' });
    vi.setSystemTime(Date.now() + HOUR);
    const off = create();
    expect(await off.stopStatus()).toMatchObject({ off: true });
    await next(off);
    expect(requested).toHaveLength(4);
    await off.restart();
    expect(await off.stopStatus()).toEqual({ lastStop: null, off: false });
    expect(throttle.isThrottled(MetadataProviderKey.GOODREADS)).toBe(false);
    expect(await next(off)).toMatchObject({ outcome: 'saved' });
    expect(requested.every(({ agent }) => agent === LIST_USER_AGENT)).toBe(true);
  });

  it.each([403, 404, 503])('sends no page when robots.txt gives %i', async (status) => {
    const { next, replies, requested, service } = setup();
    replies.push(...Array.from({ length: 3 }, () => new Response('', { status })));
    expect(await next()).toMatchObject({ outcome: status === 403 ? 'stopped' : 'robots' });
    expect(requested.every(({ path }) => path === '/robots.txt')).toBe(true);
    expect((await service.stopStatus()).lastStop?.status ?? null).toBe(status === 403 ? status : null);
  });

  it('ignores an administrative restart after one stop', async () => {
    const { next, service, replies, fetch } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response('', { status: 403 }));
    await next();
    await service.restart();
    expect(await service.stopStatus()).toMatchObject({ off: false, lastStop: { status: 403 } });
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(await next()).toMatchObject({ outcome: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next()).toMatchObject({ outcome: 'saved' });
  });

  it('reports a malformed redirect and sends no further request', async () => {
    const { next, replies, fetch } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response(null, { status: 302, headers: { Location: 'https://[' } }));
    expect(await next()).toMatchObject({ outcome: 'failed', statuses: [200, 302] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the status of an oversized page and does not retry it', async () => {
    const { next, replies, fetch } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new Response('body', { headers: { 'content-length': '5000000' } }));
    expect(await next()).toMatchObject({ outcome: 'failed', statuses: [200, 200] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never sends a disallowed path and does not stop', async () => {
    const { next, replies, requested, service } = setup();
    replies.push(new Response('User-agent: *\nDisallow: /book/show/1'));
    expect(await next()).toMatchObject({ outcome: 'disallowed' });
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt']);
    expect(await service.stopStatus()).toEqual({ lastStop: null, off: false });
  });

  it('paces the next page even after a restart and when a reader opens a book', async () => {
    const { next, create, service, options, requested } = setup();
    await next();
    options.background.mockResolvedValue(false);
    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    options.metadataBusy.mockResolvedValue(false);
    const last = requested.at(-1)!.at;
    vi.setSystemTime(last + GAP - 1);
    await next(create());
    expect(requested.at(-1)?.path).toBe('/book/show/1');
    vi.setSystemTime(last + GAP);
    expect(await next(create())).toMatchObject({ goodreadsId: '17', outcome: 'saved' });
    expect(requested.at(-1)?.at).toBeGreaterThanOrEqual(last + GAP);
  });

  it('reports only an accessible queued request and hides statuses while paused', async () => {
    const { service, options, throttle } = setup();
    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    expect(await service.openStatus(opened, ['17'])).toBe('queued');
    expect(await service.openStatus(opened, [])).toBe('later');
    throttle.record(MetadataProviderKey.GOODREADS, 60);
    expect(await service.openStatus(opened, ['17'])).toBe('later');
  });

  it('tells a page that is not read yet from one that was read, in every state', async () => {
    const { service, cache, options } = setup();
    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    expect(await service.openStatus(opened, ['17'])).toBe('queued');
    await vi.advanceTimersByTimeAsync(0);
    options.enabled.mockResolvedValue(false);
    expect(await service.openStatus(opened, ['17'])).toBe('later');
    options.enabled.mockResolvedValue(true);
    for (const state of [{ off: true }, { stopUntil: Date.now() + 1_000 }, { restUntil: Date.now() + 1_000 }]) {
      await cache.set('feel', 'goodreads-fill', 'state', state);
      expect(await service.openStatus(opened, ['17'])).toBe('later');
    }
    await bookPage.saveBookPage(cache, '17', { workId: null, genres: [], reviews: [] });
    expect(await service.openStatus(opened, ['17'])).toBeUndefined();
    await cache.set('feel', 'goodreads-open', key, { at: Date.now(), goodreadsId: null, reason: 'no_id' });
    expect(await service.openStatus(opened, [])).toBeUndefined();
    await cache.set('feel', 'goodreads-fill', 'state', {});
    expect(await service.openStatus(opened, [])).toBe('unavailable');
  });

  it.each([404, 410, 200])('says a gone or mismatched page is unavailable until it may be asked again (%i)', async (status) => {
    const { service, next, options, replies } = setup();
    options.background.mockResolvedValue(false);
    replies.push(new Response('User-agent: *\nAllow: /'), status === 200 ? page(99) : new Response('', { status }));
    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    options.metadataBusy.mockResolvedValue(false);
    expect(await next()).toMatchObject({ goodreadsId: '17', outcome: 'gone' });
    expect(await service.openStatus(opened, ['17'])).toBe('unavailable');
    options.enabled.mockResolvedValue(false);
    expect(await service.openStatus(opened, ['17'])).toBe('unavailable');
    vi.setSystemTime(Date.now() + 30 * DAY);
    expect(await service.openStatus(opened, ['17'])).toBe('later');
  });

  it('says so only when every Goodreads ID of the book is gone, and never for a page that only failed', async () => {
    const { service, cache } = setup();
    const putOff = (id: string, days: number) =>
      cache.set('feel', 'goodreads-page-failed', id, { failedAt: Date.now(), until: Date.now() + days * DAY });
    await putOff('17', 30);
    expect(await service.openStatus(opened, ['17', '18'])).toBe('later');
    await putOff('18', 1);
    expect(await service.openStatus(opened, ['17', '18'])).toBe('later');
    await putOff('18', 30);
    expect(await service.openStatus(opened, ['17', '18'])).toBe('unavailable');
    await bookPage.saveBookPage(cache, '18', { workId: null, genres: [], reviews: [] });
    expect(await service.openStatus(opened, ['17', '18'])).toBeUndefined();
  });

  it('rechecks the opened list after pacing the robots request', async () => {
    const { service, requested } = setup();
    const result = service.fetchNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt']);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(GAP);
    await expect(result).resolves.toMatchObject({ key, goodreadsId: '17', outcome: 'saved' });
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt', '/book/show/17']);
  });

  it('checks robots before following a book redirect', async () => {
    const { next, replies, requested } = setup();
    replies.push(
      new Response('User-agent: *\nDisallow: /book/show/99'),
      new Response(null, {
        status: 302,
        headers: { Location: '/book/show/99' },
      }),
    );
    expect(await next()).toMatchObject({ outcome: 'disallowed', statuses: [200, 302] });
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt', '/book/show/1']);
  });

  it('follows one same-origin book redirect and retains every status', async () => {
    const { next, replies, requested } = setup();
    replies.push(
      new Response('User-agent: *\nAllow: /'),
      new Response(null, {
        status: 302,
        headers: { Location: '/book/show/1-lantern' },
      }),
      page(1),
    );
    expect(await next()).toMatchObject({ outcome: 'saved', statuses: [200, 302, 200] });
    expect(requested.at(-1)).toMatchObject({ path: '/book/show/1-lantern', agent: LIST_USER_AGENT });
    expect(requested[2].at - requested[1].at).toBe(GAP);
  });

  it('prioritizes newly opened books each turn and uses only those when taste is off', async () => {
    const { next, service, options, cache } = setup();
    options.metadataBusy.mockResolvedValue(true);
    expect(service.open(opened, ['17'])).toBeUndefined();
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    expect(await cache.get('feel', 'goodreads-open', key)).toBeUndefined();
    expect(await cache.get('feel', 'goodreads-opened', 'next')).toHaveLength(1);
    options.metadataBusy.mockResolvedValue(false);
    options.background.mockResolvedValue(false);
    expect(await next()).toMatchObject({ key, goodreadsId: '17' });
    await vi.advanceTimersByTimeAsync(GAP);
    await next();
    expect(options.wanted.goodreadsNext).not.toHaveBeenCalled();
    options.background.mockResolvedValue(true);
    expect(await next()).toMatchObject({ bookId: 1 });
  });

  it('resolves from a saved list only without an own ID and caches no_id for 30 days', async () => {
    const { service, options, cache } = setup();
    options.metadataBusy.mockResolvedValue(true);
    options.listId.mockResolvedValueOnce('19');
    service.open(opened, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(await cache.get('feel', 'goodreads-open', key)).toMatchObject({ goodreadsId: '19', from: 'list' });
    const other = { ...opened, title: 'A Copper Compass' };
    service.open(other, []);
    await vi.advanceTimersByTimeAsync(0);
    service.open(other, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(options.listId).toHaveBeenCalledTimes(2);
    expect(await cache.get('feel', 'goodreads-open', workKey({ title: other.title, authors: [other.author] }))).toMatchObject({
      goodreadsId: null,
      reason: 'no_id',
    });
  });

  it('ignores opens when the metadata provider is disabled', async () => {
    const { service, options, cache, next, fetch } = setup();
    options.enabled.mockResolvedValue(false);
    service.open(opened, ['17']);
    await next();
    expect(await cache.get('feel', 'goodreads-opened', 'next')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves the unattended queue idle when off and still looks up a book a reader opens', async () => {
    const { service, options, cache, create, requested } = setup();
    options.on.mockResolvedValue(false);
    service.resume(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(cache.claimLease).not.toHaveBeenCalled();
    expect(options.metadataBusy).not.toHaveBeenCalled();
    expect(options.wanted.goodreadsNext).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(requested).toEqual([]);

    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    expect(await service.openStatus(opened, ['17'])).toBe('queued');
    options.metadataBusy.mockResolvedValue(false);
    create().resume(vi.fn());
    await vi.runAllTimersAsync();
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt', '/book/show/17']);
    expect(options.wanted.goodreadsNext).not.toHaveBeenCalled();
  });

  it('starts on enable and finishes the page in flight when disabled', async () => {
    const { service, options, fetch, requested } = setup();
    options.on.mockResolvedValue(false);
    let finishPage!: (response: Response) => void;
    fetch.mockResolvedValueOnce(new Response('User-agent: *\nAllow: /'));
    fetch.mockImplementationOnce(() => new Promise((resolve) => (finishPage = resolve)));

    options.on.mockResolvedValue(true);
    service.backgroundChanged(true);
    await vi.advanceTimersByTimeAsync(GAP);
    expect(finishPage).toBeTypeOf('function');

    options.on.mockResolvedValue(false);
    service.backgroundChanged(false);
    finishPage(page(1));
    await vi.advanceTimersByTimeAsync(0);
    expect((await service.saved(['1'])).get('1')?.reviews).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(GAP * 2);
    expect(fetch).toHaveBeenCalledTimes(2);

    options.on.mockResolvedValue(true);
    service.backgroundChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(requested.at(-1)?.path).toBe('/book/show/2');
    service.onModuleDestroy();
  });

  it('cancels the pacing timer before the next background page when switched off', async () => {
    const { service, options, requested, cache } = setup();
    service.resume(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt']);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    options.on.mockResolvedValue(false);
    service.backgroundChanged(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(cache.releaseLease).toHaveBeenCalledWith('feel', 'lease', 'goodreads-fill', expect.any(Date), expect.any(Date));
    await vi.advanceTimersByTimeAsync(GAP * 2);
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt']);
  });

  it('waits for the metadata queue, shared cooldown, and a recent external book page', async () => {
    const { next, options, fetch, throttle } = setup();
    options.metadataBusy.mockResolvedValueOnce(true);
    await next();
    throttle.record(MetadataProviderKey.GOODREADS, 60);
    await next();
    vi.setSystemTime(Date.now() + 60_000);
    options.lastMetadataPage.mockResolvedValueOnce({ at: Date.now() - GAP + 1 });
    await next();
    expect(fetch).not.toHaveBeenCalled();
    expect(await next()).toMatchObject({ outcome: 'saved' });
  });

  it('holds one lease even while robots is pending on the first server', async () => {
    const { service, fetch, create } = setup();
    let finish!: (response: Response) => void;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = service.fetchNext();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + GAP);
    await expect(create().fetchNext()).resolves.toMatchObject({ outcome: 'busy' });
    finish(new Response('User-agent: *\nAllow: /'));
    await vi.runAllTimersAsync();
    await expect(first).resolves.toMatchObject({ outcome: 'saved' });
  });

  it.each([404, 410, 200])('marks a gone or mismatched book for thirty days (%i)', async (status) => {
    const { next, replies, cache, service } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), status === 200 ? page(99) : new Response('', { status }));
    expect(await next()).toMatchObject({ outcome: 'gone' });
    expect(await cache.get('feel', 'goodreads-page-failed', '1')).toMatchObject({ until: Date.now() + 30 * DAY });
    expect(await service.stopStatus()).toEqual({ off: false, lastStop: null });
  });

  it('marks timeouts, exhausted retries, and unreadable pages for a day and rests after three', async () => {
    const { next, replies, cache, create, fetch } = setup();
    replies.push(new Response('User-agent: *\nAllow: /'), new DOMException('Timed out', 'TimeoutError'));
    expect(await next()).toMatchObject({ outcome: 'failed', statuses: [200] });
    expect(await cache.get('feel', 'goodreads-page-failed', '1')).toMatchObject({ until: Date.now() + DAY });
    await vi.advanceTimersByTimeAsync(GAP);
    replies.push(...Array.from({ length: 3 }, () => new Response('', { status: 503 })));
    expect(await next()).toMatchObject({ outcome: 'failed', statuses: [503, 503, 503] });
    await vi.advanceTimersByTimeAsync(GAP);
    replies.push(new Response('The page did not include book data'));
    expect(await next()).toMatchObject({ outcome: 'failed' });
    const calls = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(GAP);
    await next(create());
    expect(fetch).toHaveBeenCalledTimes(calls);
    vi.setSystemTime(Date.now() + HOUR);
    expect(await next(create())).toMatchObject({ outcome: 'saved' });
  });

  it.each([
    ['7200', 2 * HOUR],
    ['1', HOUR],
    [new Date(now.getTime() + 3 * HOUR).toUTCString(), 3 * HOUR - GAP],
    ['9'.repeat(400), 7 * DAY],
    ['invalid', HOUR],
  ])('rests without retrying or stopping for a 503 with Retry-After %s', async (header, rest) => {
    const { next, replies, requested, service, throttle, create } = setup();
    replies.push(new Response('User-agent: *'), new Response('', { status: 503, headers: { 'Retry-After': header } }));
    expect(await next()).toMatchObject({ outcome: 'failed', statuses: [200, 503] });
    const at = requested[1].at;
    expect(await service.stopStatus()).toEqual({ lastStop: null, off: false });
    expect(throttle.isThrottled(MetadataProviderKey.GOODREADS)).toBe(false);
    vi.setSystemTime(at + rest - 1);
    expect(await next(create())).toMatchObject({ outcome: 'blocked' });
    expect(requested).toHaveLength(2);
    vi.setSystemTime(at + rest);
    expect(await next(create())).toMatchObject({ outcome: 'saved' });
  });

  it('blocks pages until a failed stop write succeeds and merges it with stricter saved pacing', async () => {
    const { next, cache, service, replies, fetch } = setup();
    const set = cache.set.bind(cache);
    let fail = true;
    vi.spyOn(cache, 'set').mockImplementation((kind, domain, key, value) => {
      if (fail && domain === 'goodreads-fill' && (value as { lastStop?: unknown }).lastStop) {
        return Promise.reject(new Error('write unavailable'));
      }
      return set(kind, domain, key, value);
    });
    replies.push(new Response('User-agent: *'), new Response('', { status: 403 }));
    await expect(next()).resolves.toMatchObject({ outcome: 'stopped' });
    expect(await service.stopStatus()).toMatchObject({ lastStop: { status: 403 }, off: false });
    expect(await cache.get('feel', 'goodreads-fill', 'state')).toMatchObject({ lastStop: null });
    await vi.advanceTimersByTimeAsync(HOUR);
    await expect(next()).resolves.toMatchObject({ outcome: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(2);
    const saved = await cache.get<object>('feel', 'goodreads-fill', 'state');
    await set('feel', 'goodreads-fill', 'state', { ...saved, restUntil: Date.now() + HOUR });
    fail = false;
    await expect(next()).resolves.toMatchObject({ outcome: 'blocked' });
    expect(await cache.get('feel', 'goodreads-fill', 'state')).toMatchObject({
      lastStop: { status: 403 },
      restUntil: Date.now() + HOUR,
    });
  });

  it('keeps another worker behind the lease while a stop write is pending', async () => {
    const { next, cache, replies, fetch, create } = setup();
    const set = cache.set.bind(cache);
    vi.spyOn(cache, 'set').mockImplementation((kind, domain, key, value) => {
      if (domain === 'goodreads-fill' && (value as { lastStop?: unknown }).lastStop) return Promise.reject(new Error('write unavailable'));
      return set(kind, domain, key, value);
    });
    replies.push(new Response('User-agent: *'), new Response('', { status: 403 }));
    expect(await next()).toMatchObject({ outcome: 'stopped' });
    await vi.advanceTimersByTimeAsync(GAP);
    expect(await next(create(new ProviderThrottleTracker()))).toMatchObject({ outcome: 'busy' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('clears an unsaved second stop on restart while preserving the cooldown', async () => {
    const { next, cache, service, replies, fetch, create } = setup();
    replies.push(new Response('User-agent: *'), new Response('', { status: 403 }));
    await next();
    await vi.advanceTimersByTimeAsync(HOUR);
    const set = cache.set.bind(cache);
    vi.spyOn(cache, 'set').mockImplementation((kind, domain, key, value) => {
      if (domain === 'goodreads-fill' && (value as { off?: boolean }).off) return Promise.reject(new Error('write unavailable'));
      return set(kind, domain, key, value);
    });
    replies.push(new Response('', { status: 429, headers: { 'Retry-After': '7200' } }));
    expect(await next()).toMatchObject({ outcome: 'stopped' });
    expect(await service.stopStatus()).toMatchObject({ off: true, lastStop: { status: 429 } });
    await service.restart();
    expect(await service.stopStatus()).toEqual({ off: false, lastStop: null });
    expect(await create().stopStatus()).toEqual({ off: false, lastStop: null });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(await next()).toMatchObject({ outcome: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('sends nothing if it cannot persist the page start', async () => {
    const { next, cache, fetch } = setup();
    vi.spyOn(cache, 'set').mockRejectedValue(new Error('write unavailable'));
    expect(await next()).toMatchObject({ outcome: 'blocked' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('treats thrown parsers and failed page saves as one-day failures and rests after three', async () => {
    const { next, cache, fetch } = setup();
    vi.spyOn(bookPage, 'parseGoodreadsBookPage').mockImplementationOnce(() => {
      throw new SyntaxError('unreadable');
    });
    const save = vi.spyOn(bookPage, 'saveBookPage');
    for (const id of ['1', '2', '3']) {
      if (id !== '1') save.mockRejectedValueOnce(new Error('write unavailable'));
      expect(await next()).toMatchObject({ outcome: 'failed', goodreadsId: id });
      expect(await cache.get('feel', 'goodreads-page-failed', id)).toEqual({ failedAt: Date.now(), until: Date.now() + DAY });
      await vi.advanceTimersByTimeAsync(GAP);
    }
    const calls = fetch.mock.calls.length;
    expect(await next()).toMatchObject({ outcome: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(calls);
  });

  it('rests in memory even if both the failure mark and the state write fail', async () => {
    const { next, cache, replies, fetch, service } = setup();
    const set = cache.set.bind(cache);
    vi.spyOn(cache, 'set').mockImplementation((kind, domain, key, value) => {
      if (domain === 'goodreads-page-failed' || (domain === 'goodreads-fill' && (value as { restUntil?: number }).restUntil)) {
        return Promise.reject(new Error('write unavailable'));
      }
      return set(kind, domain, key, value);
    });
    replies.push(new Response('User-agent: *'), new Response('unreadable'));
    expect(await next()).toMatchObject({ outcome: 'failed' });
    await vi.advanceTimersByTimeAsync(GAP);
    expect(await next(service)).toMatchObject({ outcome: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['fill', 'metadata'])('waits only one gap for a future %s timestamp', async (source) => {
    const { next, cache, options, fetch } = setup();
    const at = Date.now() + HOUR;
    if (source === 'fill') await cache.set('feel', 'goodreads-fill', 'state', { lastStart: at });
    else options.lastMetadataPage.mockResolvedValue({ at });
    expect(await next()).toMatchObject({ outcome: source === 'fill' ? 'paced' : 'blocked' });
    await vi.advanceTimersByTimeAsync(GAP - 1);
    await next();
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await next()).toMatchObject({ outcome: 'saved' });
  });

  it('uses monotonic elapsed time if the wall clock jumps forward between requests', async () => {
    const { next, requested } = setup();
    await next();
    vi.setSystemTime(Date.now() + HOUR);
    expect(await next()).toMatchObject({ outcome: 'paced' });
    await vi.advanceTimersByTimeAsync(GAP);
    expect(await next()).toMatchObject({ outcome: 'saved' });
    expect(requested).toHaveLength(3);
  });

  it('sends no book page if a successful robots response has no User-agent line', async () => {
    const { next, replies, requested } = setup();
    replies.push(new Response('<html>Not a robots file</html>'));
    expect(await next()).toMatchObject({ outcome: 'robots', statuses: [200] });
    expect(requested.map(({ path }) => path)).toEqual(['/robots.txt']);
  });

  it.each([
    ['User-agent: *\nCrawl-delay: 60', 60_000],
    ['User-agent: *\nCrawl-delay: 60\nUser-agent: BookOrbit\nCrawl-delay: 90', 90_000],
    ['User-agent: *\nCrawl-delay: 50\nUser-agent: BookOrbit\nCrawl-delay: 5000', 600_000],
    ['User-agent: OtherBot\nCrawl-delay: 700\nUser-agent: *\nCrawl-delay: 5', GAP],
  ])('paces requests using the applicable robots Crawl-delay in %s', async (robots, delay) => {
    const { next, replies, requested, create } = setup();
    replies.push(new Response(robots));
    expect(await next()).toMatchObject({ outcome: 'saved' });
    expect(requested[1].at - requested[0].at).toBe(delay);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(await next(create())).toMatchObject({ outcome: 'paced' });
    await vi.advanceTimersByTimeAsync(1);
    expect(await next(create())).toMatchObject({ outcome: 'saved' });
  });

  it('notifies only for saved reviews from groups 2 to 5', async () => {
    const { service, options, requested } = setup();
    const onSaved = vi.fn().mockResolvedValue(undefined);
    options.wanted.goodreadsNext.mockResolvedValueOnce([wantedBook(1, 2), wantedBook(2, 5), wantedBook(3, 6)]).mockResolvedValue([]);
    options.metadataBusy.mockResolvedValue(true);
    service.open(opened, ['17']);
    await vi.advanceTimersByTimeAsync(0);
    options.metadataBusy.mockResolvedValue(false);
    service.resume(onSaved);
    await vi.runAllTimersAsync();
    expect(requested.map(({ path }) => path).slice(1, 5)).toEqual(['/book/show/17', '/book/show/1', '/book/show/2', '/book/show/3']);
    expect(onSaved.mock.calls).toHaveLength(2);
  });
});
