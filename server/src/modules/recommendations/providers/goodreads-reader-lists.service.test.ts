import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DiscoverSourceError } from './discover-source';
import { GoodreadsReaderListsService } from './goodreads-reader-lists.service';

afterEach(() => vi.restoreAllMocks());

function cache() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
    getMany: vi.fn(() => Promise.resolve(new Map())),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
  };
}

describe('GoodreadsReaderListsService logs', () => {
  it('logs the fetched pages for a book', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const client = {
      bookLists: vi.fn(() => Promise.resolve([{ id: '9', title: 'Litrpg', books: 20, voters: 50 }])),
      readerList: vi.fn(() => Promise.resolve([])),
    };
    await new GoodreadsReaderListsService(cache() as never, client as never, undefined, true).forSeeds(['123']);
    expect(debug).toHaveBeenCalledWith(
      expect.stringMatching(/^\[discover\.goodreads_reader_lists\] \[end\] bookId="123" durationMs=\d+ pages=2 lists=1 /),
    );
  });

  it('logs a failed fetch with the book', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = { bookLists: vi.fn(() => Promise.reject(new DiscoverSourceError('Goodreads refused', 'source'))), readerList: vi.fn() };
    await new GoodreadsReaderListsService(cache() as never, client as never, undefined, true).forSeeds(['123']);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/^\[discover\.goodreads_reader_lists\] \[fail\] bookId="123" durationMs=\d+ pages=1 errorClass=DiscoverSourceError /),
    );
  });
});
