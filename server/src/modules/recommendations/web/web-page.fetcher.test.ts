import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GoodreadsBudget } from '../lists/goodreads-budget';

import { ensureSafeUrl } from '../../../common/utils/ssrf.utils';

const routes = new Map<string, () => Response>();
const asked: string[] = [];
const lists = { goodreadsEnabled: vi.fn(() => Promise.resolve(true)) };

// The real address check runs on every hop; only the network is replaced. Hosts here are IP literals or names that
// need no DNS, so the check decides without a lookup.
vi.mock('../../../common/utils/safe-fetch', () => ({
  safeFetch: vi.fn(async (url: string, _init: unknown, options: Parameters<typeof ensureSafeUrl>[1]) => {
    await ensureSafeUrl(url.replace('www.goodreads.com', '93.184.216.34'), options);
    asked.push(url);
    const route = routes.get(url);
    return route ? route() : new Response('not found', { status: 404 });
  }),
}));

const { WebPageFetcher } = await import('./web-page.fetcher');

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(`<html><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('WebPageFetcher', () => {
  beforeEach(() => {
    routes.clear();
    asked.length = 0;
    lists.goodreadsEnabled.mockReset().mockResolvedValue(true);
  });

  it('reports critic robots cooldowns and rereads the file on the next attempt', async () => {
    const origin = 'https://93.184.216.34';
    const url = `${origin}/review`;
    routes.set(`${origin}/robots.txt`, () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page(url, { critic: true })).toMatchObject({ kind: 'refused', status: 429, retryAfterSeconds: 120 });
    routes.set(`${origin}/robots.txt`, () => new Response('User-agent: *\nCrawl-delay: 7\nUser-agent: BookOrbit\nCrawl-delay: 900'));
    routes.set(url, () => html('Fictional fixture'));
    expect(await fetcher.page(url, { critic: true })).toMatchObject({ kind: 'page', crawlDelayMs: 600_000 });
  });

  it.each([
    ['Thu, 01 Jan 2099 00:00:00 GMT', 86_400],
    ['1.5', undefined],
    ['unexpected', undefined],
    ['0', undefined],
    ['Thu, 01 Jan 2015 00:00:00 GMT', undefined],
    ['12', 12],
  ])('interprets a critic Retry-After of %s', async (header, seconds) => {
    const url = 'https://93.184.216.34/review';
    routes.set(url, () => new Response(null, { status: 429, headers: { 'retry-after': header } }));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page(url, { critic: true })).toEqual({
      kind: 'refused',
      reason: 'status',
      status: 429,
      ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
    });
  });

  it.each([
    [429, '12', 12],
    [503, '12', 12],
    [429, '172800', 172_800],
    [429, '999999999', 7_776_000],
    [429, 'Thu, 01 Jan 2099 00:00:00 GMT', 7_776_000],
    [429, 'unexpected', undefined],
    [429, '0', undefined],
    [429, 'Thu, 01 Jan 2015 00:00:00 GMT', undefined],
    [403, '12', undefined],
  ])('hands over the wait of a web article that answers %s with Retry-After %s', async (status, header, seconds) => {
    const url = 'https://93.184.216.34/review';
    routes.set(url, () => new Response(null, { status, headers: { 'retry-after': header } }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page(url)).toEqual({
      kind: 'refused',
      reason: 'status',
      status,
      ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
    });
  });

  it.each([429, 503])('says when a web article answering %s is a challenge', async (status) => {
    const url = 'https://93.184.216.34/review';
    routes.set(url, () => new Response(null, { status, headers: { 'cf-mitigated': 'challenge', 'retry-after': '12' } }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page(url)).toEqual({ kind: 'refused', reason: 'status', status, challenge: true });
  });

  it('reads the wait of a critic page that answers 503', async () => {
    const url = 'https://93.184.216.34/review';
    routes.set(url, () => new Response(null, { status: 503, headers: { 'retry-after': '12' } }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page(url, { critic: true })).toEqual({
      kind: 'refused',
      reason: 'status',
      status: 503,
      retryAfterSeconds: 12,
    });
  });

  it.each([
    ['259200', 259_200],
    ['999999999', 7_776_000],
  ])('keeps a robots.txt 429 for a web article as long as Retry-After %s asks', async (header, seconds) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.now();
      const url = 'https://93.184.216.34/list';
      routes.set('https://93.184.216.34/robots.txt', () => new Response(null, { status: 429, headers: { 'retry-after': header } }));
      const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
      const refused = { kind: 'refused', reason: 'robots', unread: true, status: 429 };
      expect(await fetcher.page(url)).toEqual({ ...refused, retryAfterSeconds: seconds });
      vi.setSystemTime(start + (seconds - 3600) * 1000);
      expect(await fetcher.page(url)).toEqual({ ...refused, retryAfterSeconds: 3600 });
      expect(asked).toHaveLength(1);
      vi.setSystemTime(start + (seconds + 1) * 1000);
      await fetcher.page(url);
      expect(asked).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a critic robots.txt that answers 400 as no rules, like a list', async () => {
    const url = 'https://93.184.216.34/review';
    routes.set('https://93.184.216.34/robots.txt', () => new Response(null, { status: 400 }));
    routes.set(url, () => html('Fictional fixture'));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page(url, { critic: true })).toMatchObject({ kind: 'page' });
  });

  it('refuses a challenge before following its redirect, while list reads keep their behavior', async () => {
    const origin = 'https://93.184.216.34';
    const url = `${origin}/review`;
    const next = `${origin}/other`;
    routes.set(url, () => new Response(null, { status: 302, headers: { 'cf-mitigated': 'challenge', location: next } }));
    routes.set(next, () => html('Fictional fixture'));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page(url, { critic: true })).toMatchObject({ kind: 'refused', reason: 'status', status: 302 });
    expect(asked).not.toContain(next);
    expect(await fetcher.page(url)).toMatchObject({ kind: 'page', url: next });
  });

  it('reads a page robots.txt allows', async () => {
    routes.set('https://93.184.216.34/robots.txt', () => new Response('User-agent: *\nDisallow: /private', { status: 200 }));
    routes.set('https://93.184.216.34/list', () => html('<p>Books</p>'));
    const outcome = await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/list');
    expect(outcome).toMatchObject({ kind: 'page', url: 'https://93.184.216.34/list' });
  });

  it('charges Goodreads robots and an allowed list to the shared budget', async () => {
    const origin = 'https://www.goodreads.com';
    const list = `${origin}/list/show/47732.Another_List`;
    const robots = `${origin}/robots.txt`;
    routes.set(robots, () => new Response('User-agent: BookOrbit\nDisallow: /private'));
    routes.set(list, () => html('<p>A Goodreads list</p>'));
    let now = Date.now();
    const budget = new GoodreadsBudget(
      {
        now: () => now,
        sleep: (ms) => {
          now += ms;
          return Promise.resolve();
        },
      },
      undefined,
      undefined,
      2,
    );
    const fetcher = new WebPageFetcher(budget, lists);
    expect(await fetcher.page(list)).toMatchObject({ kind: 'page', url: list });
    expect(budget.state().sentAt).toHaveLength(2);
    expect(await fetcher.page(`${origin}/private/list`)).toEqual({ kind: 'refused', reason: 'robots' });
    expect(await fetcher.page(`${origin}/list/show/47733`)).toEqual({
      kind: 'skipped',
      reason: 'goodreads_budget',
      detail: 'Goodreads daily budget is spent',
    });
    expect(asked).toEqual([robots, list]);
  });

  it('skips disabled Goodreads on direct requests, page redirects and robots redirects', async () => {
    const origin = 'https://93.184.216.34';
    const list = 'https://www.goodreads.com/list/show/47732';
    const budget = new GoodreadsBudget();
    const fetcher = new WebPageFetcher(budget, lists);
    const skipped = { kind: 'skipped', reason: 'goodreads_budget', detail: 'Goodreads is disabled' };
    lists.goodreadsEnabled.mockResolvedValue(false);

    expect(await fetcher.page(list)).toEqual(skipped);
    expect(asked).toEqual([]);

    const entry = `${origin}/list`;
    routes.set(entry, () => redirect(list));
    expect(await fetcher.page(entry)).toEqual(skipped);
    expect(asked).toEqual([`${origin}/robots.txt`, entry]);

    const otherOrigin = 'https://93.184.216.35';
    routes.set(`${otherOrigin}/robots.txt`, () => redirect('https://www.goodreads.com/robots.txt'));
    expect(await fetcher.page(`${otherOrigin}/list`)).toEqual(skipped);
    expect(asked.at(-1)).toBe(`${otherOrigin}/robots.txt`);
    expect(asked.every((url) => !url.includes('goodreads.com'))).toBe(true);
    expect(budget.state().sentAt).toHaveLength(0);
  });

  it('uses the Goodreads budget on a redirect and pauses it after a refusal', async () => {
    const origin = 'https://www.goodreads.com';
    const entry = 'https://93.184.216.34/list';
    const list = `${origin}/list/show/47732.Another_List`;
    const robots = `${origin}/robots.txt`;
    routes.set(entry, () => redirect(list));
    routes.set(robots, () => new Response('User-agent: *\nDisallow: /private'));
    routes.set(list, () => new Response('', { status: 429 }));
    let now = Date.now();
    const budget = new GoodreadsBudget({
      now: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
    });
    const fetcher = new WebPageFetcher(budget, lists);

    expect(await fetcher.page(entry)).toEqual({ kind: 'refused', reason: 'status', status: 429 });
    expect(budget.state().sentAt).toHaveLength(2);
    expect(budget.state().stoppedUntil).toBeGreaterThan(now);
    expect(await fetcher.page(list)).toMatchObject({ kind: 'skipped', reason: 'goodreads_budget' });
    expect(asked).toEqual(['https://93.184.216.34/robots.txt', entry, robots, list]);
  });

  it('never asks for a page robots.txt disallows', async () => {
    routes.set('https://93.184.216.34/robots.txt', () => new Response('User-agent: BookOrbit\nDisallow: /', { status: 200 }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/list')).toEqual({ kind: 'refused', reason: 'robots' });
    expect(asked).toEqual(['https://93.184.216.34/robots.txt']);
  });

  it('leaves a site alone when its robots.txt fails on its side', async () => {
    routes.set('https://93.184.216.34/robots.txt', () => new Response('', { status: 503 }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/list')).toEqual({
      kind: 'refused',
      reason: 'robots',
      unread: true,
      status: 503,
    });
  });

  it.each<[string, () => Response, object]>([
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
      { unread: true },
    ],
    ['a 500', () => new Response('', { status: 500 }), { unread: true, status: 500 }],
    ['a 401', () => new Response('', { status: 401 }), {}],
    ['a 403', () => new Response('', { status: 403 }), {}],
    ['a 429', () => new Response('', { status: 429 }), { unread: true, status: 429 }],
    ['a 429 challenge', () => new Response('', { status: 429, headers: { 'cf-mitigated': 'challenge', 'retry-after': '60' } }), {}],
    ['a 500 challenge', () => new Response('', { status: 500, headers: { 'cf-mitigated': 'challenge' } }), {}],
    ['a 503 challenge', () => new Response('', { status: 503, headers: { 'cf-mitigated': 'challenge' } }), {}],
    ['a 402', () => new Response('', { status: 402 }), {}],
    ['a 407', () => new Response('', { status: 407 }), {}],
    ['a 451', () => new Response('', { status: 451 }), {}],
    ['one that is too large', () => new Response('x', { headers: { 'content-length': String(50 * 1024 * 1024) } }), {}],
  ])('says whether robots.txt could be read: %s, directly, again from memory and through a redirect', async (_, robots, extra) => {
    routes.set('https://93.184.216.34/robots.txt', robots);
    routes.set('https://93.184.216.35/list', () => redirect('https://93.184.216.34/list'));
    const refused = { kind: 'refused', reason: 'robots', ...extra };
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page('https://93.184.216.34/list')).toEqual(refused);
    expect(await fetcher.page('https://93.184.216.34/list')).toEqual(refused);
    expect(await fetcher.page('https://93.184.216.35/list')).toEqual(refused);
    expect(asked.filter((url) => url === 'https://93.184.216.34/robots.txt')).toHaveLength(1);
    expect(asked).not.toContain('https://93.184.216.34/list');
  });

  it.each([
    ['could not be read', () => new Response('', { status: 503 }), 2],
    ['refused', () => new Response('User-agent: *\nDisallow: /', { status: 200 }), 1],
  ])('keeps a robots.txt that %s in memory accordingly', async (_case, robots, reads) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      routes.set('https://93.184.216.34/robots.txt', robots);
      const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
      await fetcher.page('https://93.184.216.34/list');
      vi.setSystemTime(Date.now() + 59 * 60_000);
      await fetcher.page('https://93.184.216.34/list');
      expect(asked).toHaveLength(1);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await fetcher.page('https://93.184.216.34/list');
      expect(asked).toHaveLength(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a 403 as a refusal and does not try again another way', async () => {
    routes.set('https://93.184.216.34/list', () => new Response('blocked', { status: 403, headers: { 'content-type': 'text/html' } }));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/list')).toEqual({
      kind: 'refused',
      reason: 'status',
      status: 403,
    });
    expect(asked.filter((url) => url.endsWith('/list'))).toHaveLength(1);
  });

  it('refuses a private, loopback or link-local address in the result itself', async () => {
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    for (const url of [
      'http://10.0.0.5/list',
      'http://127.0.0.1:6262/api',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/x',
      'http://localhost/x',
    ]) {
      expect(await fetcher.page(url)).toEqual({ kind: 'skipped', reason: 'address' });
    }
    expect(asked).toEqual([]);
  });

  it('checks every redirect hop and stops at one that points inside', async () => {
    routes.set('https://93.184.216.34/list', () => redirect('http://192.168.1.1/admin'));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/list')).toEqual({ kind: 'skipped', reason: 'address' });
    expect(asked).not.toContain('http://192.168.1.1/admin');
  });

  it('checks robots.txt before following a redirect, on the same site and on another', async () => {
    routes.set('https://93.184.216.34/robots.txt', () => new Response('User-agent: *\nDisallow: /members', { status: 200 }));
    routes.set('https://93.184.216.34/list', () => redirect('/members/list'));
    routes.set('https://93.184.216.34/away', () => redirect('https://93.184.216.35/list'));
    routes.set('https://93.184.216.35/robots.txt', () => new Response('User-agent: *\nDisallow: /', { status: 200 }));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page('https://93.184.216.34/list')).toEqual({ kind: 'refused', reason: 'robots' });
    expect(await fetcher.page('https://93.184.216.34/away')).toEqual({ kind: 'refused', reason: 'robots' });
    expect(asked).not.toContain('https://93.184.216.34/members/list');
    expect(asked).not.toContain('https://93.184.216.35/list');
  });

  it('follows a few public redirects but not a loop', async () => {
    routes.set('https://93.184.216.34/a', () => redirect('/b'));
    routes.set('https://93.184.216.34/b', () => redirect('/a'));
    expect(await new WebPageFetcher(new GoodreadsBudget(), lists).page('https://93.184.216.34/a')).toEqual({ kind: 'skipped', reason: 'redirects' });
  });

  it('only reads http and https', async () => {
    routes.set('https://93.184.216.34/a', () => redirect('file:///etc/passwd'));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page('ftp://93.184.216.34/list')).toEqual({ kind: 'skipped', reason: 'scheme' });
    expect(await fetcher.page('https://93.184.216.34/a')).toEqual({ kind: 'skipped', reason: 'scheme' });
  });

  it('skips what is not HTML, and a page past the size cap', async () => {
    routes.set('https://93.184.216.34/file.pdf', () => new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } }));
    routes.set('https://93.184.216.34/huge', () => html('x', { 'content-length': String(50 * 1024 * 1024) }));
    const fetcher = new WebPageFetcher(new GoodreadsBudget(), lists);
    expect(await fetcher.page('https://93.184.216.34/file.pdf')).toEqual({ kind: 'skipped', reason: 'type' });
    expect(await fetcher.page('https://93.184.216.34/huge')).toEqual({ kind: 'skipped', reason: 'size' });
  });
});
