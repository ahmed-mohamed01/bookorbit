import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { workKey } from '../pipeline/work-identity';
import { HardcoverFeelClient } from './hardcover-feel.client';

const book = { title: 'Chrysalis', authors: ['RinoZ'] };

function client(post: ReturnType<typeof vi.fn>) {
  const hardcover = { post, searchBooks: vi.fn(() => Promise.resolve([])) };
  const providers = { getConfig: vi.fn(() => Promise.resolve({ hardcover: { enabled: true, apiKey: 'key' } })) };
  return { feel: new HardcoverFeelClient(hardcover as never, providers as never), hardcover };
}

afterEach(() => vi.restoreAllMocks());

describe('HardcoverFeelClient', () => {
  it('throws when the search fails, so the failure is never saved as a missing book', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, hardcover } = client(vi.fn(() => Promise.reject(new HardcoverRequestError('discover-feel-search', 401))));
    await expect(feel.feel(book, 'key')).rejects.toBeInstanceOf(HardcoverRequestError);
    expect(hardcover.searchBooks).not.toHaveBeenCalled();
    expect(hardcover.post).toHaveBeenCalledWith(
      'discover-feel-search',
      expect.stringContaining('query_type: "Book"'),
      { q: 'Chrysalis RinoZ', limit: 5 },
      'key',
      undefined,
      expect.objectContaining({ surfaceFailures: true }),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.hardcover_feel] [fail] workKey=${workKey(book)} `));
  });

  it('throws on a search answer without hits', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel } = client(vi.fn(() => Promise.resolve({ data: {} })));
    await expect(feel.feel(book, 'key')).rejects.toThrow('without search hits');
  });

  it('reads the matched book and its rating, and gives null when no hit is the same work', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const hit = { document: { id: '7', title: 'Chrysalis', author_names: ['RinoZ'], rating: 4.2, ratings_count: 30 } };
    const post = vi
      .fn()
      .mockResolvedValueOnce({ data: { search: { results: { hits: [hit] } } } })
      .mockResolvedValueOnce({ data: { search: { results: { hits: [{ document: { id: '8', title: 'Other', author_names: ['X'] } }] } } } });
    const { feel } = client(post);
    expect(await feel.feel(book, 'key', false)).toEqual({ feel: undefined, rating: { rating: 4.2, count: 30 } });
    expect(await feel.feel(book, 'key', false)).toBeNull();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining(`[discover.hardcover_feel] [end] workKey=${workKey(book)} `));
  });
});
