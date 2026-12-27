import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { GoodreadsBudget } from './goodreads-budget';
import { GoodreadsPagesClient } from './goodreads-pages.client';
import { GoodreadsRobots } from './goodreads-robots';
import { CHOICE_CATEGORIES, GOODREADS_SHELVES } from './list.config';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');
const clock = { now: () => 0, sleep: () => Promise.resolve() };
const SHELF = GOODREADS_SHELVES[1];

describe('GoodreadsPagesClient', () => {
  const fetchHtml = vi.fn<GoodreadsProvider['fetchHtml']>();
  let budget: GoodreadsBudget;
  let client: GoodreadsPagesClient;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    fetchHtml.mockReset();
    budget = new GoodreadsBudget(clock);
    client = new GoodreadsPagesClient({ fetchHtml } as unknown as GoodreadsProvider, budget);
  });

  const stopped = () => budget.state().stoppedUntil > 0;

  it('reads each kind of page from its own address', async () => {
    for (const name of ['goodreads-choice.html', 'goodreads-shelf.html', 'goodreads-similar.html']) {
      fetchHtml.mockResolvedValueOnce({ html: fixture(name), outcome: 'ok' });
    }
    expect((await client.choice(CHOICE_CATEGORIES[0], 2025)).books).toHaveLength(20);
    expect((await client.shelf(SHELF)).books).toHaveLength(13);
    expect((await client.similar('79106958')).books).toHaveLength(6);
    expect(fetchHtml.mock.calls.map(([url]) => url)).toEqual([
      'https://www.goodreads.com/choiceawards/readers-favorite-fantasy-books-2025',
      'https://www.goodreads.com/shelf/show/progression-fantasy',
      'https://www.goodreads.com/book/similar/79106958',
    ]);
    expect(budget.state().sentAt).toHaveLength(3);
    expect(stopped()).toBe(false);
  });

  it.each(['allow', 'disallow', 'paused'])('checks the shared robots rules and request budget for groups (%s)', async (mode) => {
    const fetchRobots = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(`User-agent: *\n${mode === 'disallow' ? 'Disallow' : 'Allow'}: /group/show`));
    try {
      const pages = new GoodreadsPagesClient({ fetchHtml } as unknown as GoodreadsProvider, budget, new GoodreadsRobots(budget));
      fetchHtml.mockResolvedValueOnce({ html: fixture('goodreads-group.html'), outcome: 'ok' });
      if (mode === 'paused') budget.stop();
      const request = pages.group('4170');
      if (mode === 'allow') {
        await expect(request).resolves.toMatchObject({ current: [{ goodreadsBookId: '10001' }, { goodreadsBookId: '10002' }] });
        expect(fetchHtml).toHaveBeenCalledWith('https://www.goodreads.com/group/show/4170', 'lookup', expect.anything());
        expect(budget.state().sentAt).toHaveLength(2);
      } else {
        await expect(request).rejects.toThrow(mode === 'paused' ? 'paused' : 'disallows');
        expect(fetchHtml).not.toHaveBeenCalled();
      }
      expect(fetchRobots).toHaveBeenCalledTimes(mode === 'paused' ? 0 : 1);
    } finally {
      fetchRobots.mockRestore();
    }
  });

  it.each([['a challenge or a 403', { html: null, outcome: 'blocked' as const }]])('stops after %s', async (_name, answer) => {
    fetchHtml.mockResolvedValueOnce(answer);
    await expect(client.shelf(SHELF)).rejects.toMatchObject({ name: 'DiscoverSourceError', scope: 'source', throttled: true });
    expect(stopped()).toBe(true);
    await expect(client.shelf(SHELF)).rejects.toMatchObject({ throttled: true });
    expect(fetchHtml).toHaveBeenCalledOnce();
  });

  it('stops after a 429', async () => {
    fetchHtml.mockRejectedValueOnce(new ProviderThrottleError());
    await expect(client.shelf(SHELF)).rejects.toMatchObject({ scope: 'source', throttled: true });
    expect(stopped()).toBe(true);
  });

  it.each([
    ['a missing page', { html: null, outcome: 'unavailable' as const, retryable: false }, 'lookup'],
    ['a lost connection', { html: null, outcome: 'unavailable' as const }, 'source'],
    ['a page it cannot read', { html: '<html></html>', outcome: 'ok' as const }, 'lookup'],
    ['an oversized page', { html: 'x'.repeat(4 * 1024 * 1024 + 1), outcome: 'ok' as const }, 'lookup'],
  ])('fails on %s without stopping', async (_name, answer, scope) => {
    fetchHtml.mockResolvedValueOnce(answer);
    await expect(client.shelf(SHELF)).rejects.toMatchObject({ name: 'DiscoverSourceError', scope, throttled: false });
    expect(stopped()).toBe(false);
  });

  it('asks once for a page Goodreads is too busy to serve', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const provider = new GoodreadsProvider({} as ConstructorParameters<typeof GoodreadsProvider>[0]);
      await expect(new GoodreadsPagesClient(provider, budget).shelf(SHELF)).rejects.toMatchObject({ throttled: true });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([401, 408, 500, 502, 504])('does not count HTTP %s as a refusal', async (status) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status })));
    try {
      const provider = new GoodreadsProvider({} as ConstructorParameters<typeof GoodreadsProvider>[0]);
      await expect(new GoodreadsPagesClient(provider, budget).shelf(SHELF)).rejects.toMatchObject({ throttled: false });
      expect(stopped()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends nothing for an invalid year or work ID, or once cancelled', async () => {
    await expect(client.choice(CHOICE_CATEGORIES[0], Number.NaN)).rejects.toMatchObject({ scope: 'lookup' });
    await expect(client.similar('1/../2')).rejects.toMatchObject({ scope: 'lookup' });
    await expect(client.similar('1', AbortSignal.abort())).rejects.toMatchObject({ name: 'DiscoverSourceError' });
    expect(fetchHtml).not.toHaveBeenCalled();
  });
});
