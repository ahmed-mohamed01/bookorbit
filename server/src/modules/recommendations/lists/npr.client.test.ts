import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import file from './__fixtures__/npr-year.json';
import { NprClient } from './npr.client';

describe('NprClient', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let client: NprClient;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
    client = new NprClient();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks for one year's file and follows no redirect", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(file));
    expect((await client.year(2025)).map(({ listId }) => listId)).toEqual(['npr:2025:sff', 'npr:2025:nonfiction']);
    const [url, init] = fetchMock.mock.calls[0];
    expect((url as URL).href).toBe('https://apps.npr.org/best-books/2025.json');
    expect(init).toMatchObject({ headers: { 'User-Agent': 'BookOrbit' }, redirect: 'error' });
  });

  it('waits 2 seconds between years', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(file)));
    const years = Promise.all([client.year(2024), client.year(2025)]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await years;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a year not yet out', () => new Response('private text', { status: 404 }), 'lookup'],
    ['a 503', () => new Response('private text', { status: 503 }), 'source'],
    ['a 429', () => new Response('private text', { status: 429 }), 'source'],
    ['malformed JSON', () => new Response('private text'), 'lookup'],
    ['another shape', () => Response.json({ books: file }), 'lookup'],
    ['an oversized body', () => new Response('[]', { headers: { 'Content-Length': String(2 * 1024 * 1024 + 1) } }), 'lookup'],
  ])('fails on %s without repeating its text', async (_name, response, scope) => {
    fetchMock.mockResolvedValueOnce(response());
    const failure = client.year(2025);
    await expect(failure).rejects.toMatchObject({ name: 'DiscoverSourceError', scope });
    await expect(failure).rejects.not.toThrow('private');
  });

  it('sends nothing for an invalid year', async () => {
    await expect(client.year(2012)).rejects.toMatchObject({ scope: 'lookup' });
    await expect(client.year(2025.5)).rejects.toMatchObject({ scope: 'lookup' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads a year's write-ups, and answers null before NPR has published them", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ books: [] }));
    await expect(client.detail(2025)).resolves.toEqual({ books: [] });
    expect((fetchMock.mock.calls[0][0] as URL).href).toBe('https://apps.npr.org/best-books/2025-detail.json');

    // Each its own client, so the spacing between requests does not apply.
    fetchMock.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    await expect(new NprClient().detail(2026)).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(new Response('Down', { status: 503 }));
    await expect(new NprClient().detail(2026)).rejects.toMatchObject({ scope: 'source' });
    await expect(new NprClient().detail(2012)).rejects.toMatchObject({ scope: 'lookup' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
