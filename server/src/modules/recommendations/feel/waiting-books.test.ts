import { describe, expect, it } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { QueuedFeelBook } from './feel.service';
import { MAX_WAITING_BOOKS, WaitingBooks } from './waiting-books';

const book = (id: string): QueuedFeelBook => ({ title: id, authors: [], description: null, genres: [], audibleId: null, goodreadsId: id });
const setup = () => new WaitingBooks(new MemoryDiscoverCache(), 'test-waiting', ({ goodreadsId }) => goodreadsId);
const ids = async (waiting: WaitingBooks) => (await waiting.list()).map(({ goodreadsId }) => goodreadsId);

describe('WaitingBooks', () => {
  it('puts new books first, in their own order, one entry per ID', async () => {
    const waiting = setup();
    await waiting.add([book('1'), book('2'), book('3')]);
    await waiting.add([book('4'), book('2'), book('4'), { ...book('5'), goodreadsId: undefined }]);
    expect(await ids(waiting)).toEqual(['4', '2', '1', '3']);
  });

  it('keeps every change of callers that write together', async () => {
    const waiting = setup();
    await waiting.add([book('1')]);
    await Promise.all([waiting.add([book('2')]), waiting.remove(new Set(['1'])), waiting.add([book('3')])]);
    expect(await ids(waiting)).toEqual(['3', '2']);
  });

  it('goes on after a failed write', async () => {
    const cache = new MemoryDiscoverCache();
    const waiting = new WaitingBooks(cache, 'test-waiting', ({ goodreadsId }) => goodreadsId);
    const set = cache.set.bind(cache);
    cache.set = () => Promise.reject(new Error('down'));
    await expect(waiting.add([book('1')])).rejects.toThrow('down');
    cache.set = set;
    await waiting.add([book('2')]);
    expect(await ids(waiting)).toEqual(['2']);
  });

  it('holds at most 1,000 books', async () => {
    const waiting = setup();
    await waiting.add(Array.from({ length: MAX_WAITING_BOOKS + 5 }, (_, i) => book(String(i))));
    expect(await waiting.list()).toHaveLength(1_000);
  });
});
