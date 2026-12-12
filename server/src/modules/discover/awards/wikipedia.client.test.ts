import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DiscoverSourceError } from '../providers/discover-source';
import { WikipediaClient } from './wikipedia.client';

const PAGE = 'World Fantasy Award\u2014Novel';

describe('WikipediaClient', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const client = new WikipediaClient();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks for one page's wikitext without saying who asks", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ parse: { title: PAGE, wikitext: '{| text' } }));

    expect(await client.wikitext(PAGE)).toBe('{| text');

    const [input, init] = fetchMock.mock.calls[0];
    const url = new URL(input as URL);
    expect(url.origin + url.pathname).toBe('https://en.wikipedia.org/w/api.php');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: 'parse',
      page: PAGE,
      prop: 'wikitext',
      redirects: '1',
      maxlag: '5',
      format: 'json',
      formatversion: '2',
    });
    expect(init).toMatchObject({ headers: { 'User-Agent': 'BookOrbit' }, redirect: 'error' });
  });

  it.each([
    ['an error in a 200', () => Response.json({ error: { code: 'maxlag', info: 'private text' } }), 'lookup'],
    ['a body without wikitext', () => Response.json({ parse: { title: PAGE } }), 'lookup'],
    ['malformed JSON', () => new Response('private text'), 'lookup'],
    ['an oversized body', () => new Response('{}', { headers: { 'Content-Length': String(2 * 1024 * 1024 + 1) } }), 'lookup'],
    ['a 404', () => new Response('private text', { status: 404 }), 'lookup'],
    ['a 429', () => new Response('private text', { status: 429 }), 'source'],
    ['a 503', () => new Response('private text', { status: 503 }), 'source'],
  ])('fails on %s without repeating its text', async (_name, response, scope) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(response());

    const error: unknown = await client.wikitext(PAGE).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(DiscoverSourceError);
    expect(error).toMatchObject({ scope });
    expect((error as Error).message).not.toContain('private');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toMatch(/^\[discover\.wikipedia\] \[fail\] page=".+" durationMs=\d+ errorClass=DiscoverSourceError error=".+" - /);
    expect(warn.mock.calls[0][0]).not.toContain('private');
  });

  it('stops reading a body that outgrows the limit', async () => {
    let chunks = 0;
    const stream = new ReadableStream({
      pull: (controller) => {
        if (++chunks > 40) controller.close();
        else controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(stream));

    await expect(client.wikitext(PAGE)).rejects.toMatchObject({ scope: 'lookup' });
    expect(chunks).toBeLessThan(20);
  });

  it('fails when Wikipedia cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client.wikitext(PAGE)).rejects.toMatchObject({ name: 'DiscoverSourceError', scope: 'source' });
  });
});
