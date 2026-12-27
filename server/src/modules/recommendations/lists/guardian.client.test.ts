import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import search from './__fixtures__/guardian-search.json';
import { GuardianClient } from './guardian.client';
import { discoverListsConfig, GUARDIAN_YEARS } from './list.config';

const KEY = 'not-a-real-key';

describe('GuardianClient', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const client = new GuardianClient({ guardianApiKey: KEY });

  /** Requests are a second apart, so a call that waits for its turn needs the clock moved on. */
  async function settle<T>(promise: Promise<T>): Promise<T> {
    // Settled before the clock moves, so a rejection is never left unhandled while the timers run.
    const outcome = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.runAllTimersAsync();
    const settled = await outcome;
    if ('error' in settled) throw settled.error;
    return settled.value;
  }

  beforeEach(() => {
    // The spacer reads the clock, so it is faked with the timers: a real millisecond passing would shorten the wait.
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('reads every round-up in one search and sends the key only in its header', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(search));
    const lists = await settle(client.lists());
    expect(lists.length).toBeGreaterThan(1);
    expect(lists[0]).toMatchObject({ publishedAt: expect.stringMatching(/^2026-12-11/) });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [input, init] = fetchMock.mock.calls[0];
    const url = new URL(input as URL);
    expect(url.origin + url.pathname).toBe('https://content.guardianapis.com/search');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      section: 'books',
      'order-by': 'newest',
      'show-fields': 'body',
      page: '1',
      'page-size': '50',
      'from-date': `${new Date().getUTCFullYear() - GUARDIAN_YEARS + 1}-01-01`,
    });
    expect(url.href).not.toContain(KEY);
    expect(init).toMatchObject({ headers: { 'api-key': KEY }, redirect: 'error' });
  });

  it('pages until a short page and returns every round-up', async () => {
    const [roundup] = search.response.results;
    const page = (count: number) => Response.json({ response: { results: Array.from({ length: count }, () => roundup) } });
    fetchMock.mockResolvedValueOnce(page(50)).mockResolvedValueOnce(page(3));
    const lists = await settle(client.lists());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[1][0] as URL).searchParams.get('page')).toBe('2');
    expect(lists).toHaveLength(1);
  });

  it('stops after ten pages', async () => {
    const [roundup] = search.response.results;
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ response: { results: Array.from({ length: 50 }, () => roundup) } })));
    await settle(client.lists());
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('keeps only round-ups, even if a yearly list was published later', async () => {
    const [roundup, annual, older] = search.response.results;
    fetchMock.mockResolvedValueOnce(
      Response.json({
        response: {
          results: [older, { ...annual, webPublicationDate: '2026-12-12T00:00:00Z' }, roundup],
        },
      }),
    );
    const lists = await settle(client.lists());
    expect(lists.map(({ listId }) => listId)).toContain(`guardian:${roundup.id}`);
    expect(lists.every(({ year }) => year === null)).toBe(true);
  });

  it.each([
    ['a refused key', () => Promise.resolve(new Response(KEY, { status: 401 })), 'lookup'],
    ['a 429', () => Promise.resolve(new Response(KEY, { status: 429 })), 'source'],
    ['another shape', () => Promise.resolve(Response.json({ message: KEY })), 'lookup'],
    ['an oversized body', () => Promise.resolve(new Response('{}', { headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) } })), 'lookup'],
    ['a key that is no valid header', () => Promise.reject(new TypeError(`invalid header value ${KEY}`)), 'source'],
  ])('fails on %s without naming the key', async (_name, answer, scope) => {
    const logged = (['warn', 'debug', 'log', 'error'] as const).map((level) => vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
    fetchMock.mockImplementationOnce(answer);

    const error: unknown = await settle(client.lists()).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ name: 'DiscoverSourceError', scope });
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).cause).toBeUndefined();
    const lines = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
    expect(lines).toContain('[discover.guardian] [fail]');
    expect(lines).not.toContain(KEY);
  });

  it.each([401, 403, 429])('stops asking for reviews for an hour after HTTP %i', async (status) => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const paused = new GuardianClient({ guardianApiKey: KEY });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    fetchMock.mockResolvedValueOnce(new Response('', { status }));
    await expect(paused.reviews('Piranesi')).rejects.toMatchObject({ name: 'DiscoverSourceError' });
    clock.mockReturnValue(now + 59 * 60_000);
    await expect(paused.reviews('Piranesi')).rejects.toMatchObject({ name: 'DiscoverSourceError' });
    expect(fetchMock).toHaveBeenCalledOnce();
    clock.mockReturnValue(now + 61 * 60_000);
    fetchMock.mockResolvedValueOnce(Response.json({ response: { results: [] } }));
    await expect(paused.reviews('Piranesi')).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('asks again at once after a server error', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const flaky = new GuardianClient({ guardianApiKey: KEY });
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json({ response: { results: [] } }));
    await expect(flaky.reviews('Piranesi')).rejects.toMatchObject({ name: 'DiscoverSourceError' });
    await expect(settle(flaky.reviews('Piranesi'))).resolves.toEqual([]);
  });

  it('does not send a review already queued when a refusal pauses reviews', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const queued = new GuardianClient({ guardianApiKey: KEY });
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429 }));
    const first = queued.reviews('Piranesi').catch((error: unknown) => error);
    const second = queued.reviews('Jonathan Strange').catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await first).toMatchObject({ name: 'DiscoverSourceError' });
    expect(await second).toMatchObject({ name: 'DiscoverSourceError', throttled: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('waits a second between requests', async () => {
    const spaced = new GuardianClient({ guardianApiKey: KEY });
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ response: { results: [] } })));
    await spaced.reviews('Piranesi');
    const second = spaced.reviews('Piranesi');
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, '', '  '])('is off with the key %j and asks nothing', async (value) => {
    vi.stubEnv('GUARDIAN_API_KEY', value);
    const off = new GuardianClient(discoverListsConfig());
    expect(off.enabled).toBe(false);
    await expect(off.lists()).rejects.toMatchObject({ name: 'DiscoverSourceError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is on with a key from the environment', () => {
    vi.stubEnv('GUARDIAN_API_KEY', ` ${KEY} `);
    expect(discoverListsConfig()).toMatchObject({ guardianApiKey: KEY });
    expect(client.enabled).toBe(true);
  });
});
