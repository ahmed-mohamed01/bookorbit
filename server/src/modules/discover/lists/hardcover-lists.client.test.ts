import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HardcoverClient } from '../../metadata-fetch/providers/hardcover/hardcover.client';
import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import type { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import lists from './__fixtures__/hardcover-lists.json';
import trendingBooks from './__fixtures__/hardcover-trending-books.json';
import trendingIds from './__fixtures__/hardcover-trending-ids.json';
import { HardcoverListsClient } from './hardcover-lists.client';

describe('HardcoverListsClient', () => {
  const post = vi.fn();
  let hardcover = { enabled: true, apiKey: 'key-1' };

  const client = () =>
    new HardcoverListsClient(
      { post } as unknown as HardcoverClient,
      { getConfig: () => Promise.resolve({ hardcover }) } as unknown as ProviderConfigService,
    );

  beforeEach(() => {
    post.mockReset();
    hardcover = { enabled: true, apiKey: 'key-1' };
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it.each([
    [{ enabled: true, apiKey: 'key-1' }, true],
    [{ enabled: false, apiKey: 'key-1' }, false],
    [{ enabled: true, apiKey: '  ' }, false],
  ])('is on only with the provider on and a key: %o', async (config, on) => {
    hardcover = config;
    expect(await client().enabled()).toBe(on);
  });

  it('asks for the trending ids, then those books, with the provider key and failures surfaced', async () => {
    post.mockResolvedValueOnce(trendingIds).mockResolvedValueOnce(trendingBooks);

    const [list] = await client().trending();

    expect(list.books).toHaveLength(12);
    expect(post).toHaveBeenCalledTimes(2);
    const [op, query, variables, apiKey, signal, options] = post.mock.calls[0];
    expect([op, variables, apiKey, signal, options]).toEqual([
      'discover-trending-ids',
      { limit: 40 },
      'key-1',
      undefined,
      { timeoutMs: 30_000, surfaceFailures: true },
    ]);
    expect(query).toContain('books_trending(duration: month');
    expect(post.mock.calls[1][2]).toEqual({ ids: readIds() });
  });

  it('asks for the popular lists in one request', async () => {
    post.mockResolvedValueOnce(lists);

    expect((await client().popularLists()).map(({ listId }) => listId)).toEqual(['hardcover-list:3', 'hardcover-list:120']);
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][2]).toEqual({ lists: 5, books: 40, minBooks: 10 });
    expect(post.mock.calls[0][1]).toContain('order_by: { likes_count: desc }');
  });

  it('fails rather than return an empty list when the answer cannot be read', async () => {
    post.mockResolvedValueOnce({ data: { books_trending: { ids: [1, 2] } } });
    await expect(client().trending()).rejects.toThrow('could not be read');
    expect(post).toHaveBeenCalledOnce();
  });

  it('passes on a failed request', async () => {
    post.mockRejectedValueOnce(new HardcoverRequestError('discover-popular-lists', 429));
    await expect(client().popularLists()).rejects.toThrow();
  });

  it('asks nothing while Hardcover is off', async () => {
    hardcover = { enabled: false, apiKey: 'key-1' };
    await expect(client().trending()).rejects.toThrow('Hardcover is off');
    expect(post).not.toHaveBeenCalled();
  });
});

function readIds(): number[] {
  return trendingIds.data.books_trending.ids;
}
