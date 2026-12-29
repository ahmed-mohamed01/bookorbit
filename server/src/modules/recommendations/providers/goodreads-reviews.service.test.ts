import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { utcDay } from '../feel/feel-ai.service';
import type { QueuedFeelBook } from '../feel/feel.service';
import { DiscoverSourceError } from './discover-source';
import { saveBookPage, type GoodreadsBookPage } from './goodreads-book-page';
import { GoodreadsPageError } from './goodreads-similar.client';
import { GOODREADS_REVIEW_PAGES_PER_DAY, GoodreadsReviewsService } from './goodreads-reviews.service';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};
const full: GoodreadsBookPage = { workId: '42', genres: ['Fantasy'], reviews: [{ id: 'r', text: 'A secret opinion', rating: 5, likes: 1 }] };
const unreadable: GoodreadsBookPage = { workId: '42', genres: [], reviews: [], problem: 'unreadable' };
const empty: GoodreadsBookPage = { workId: '42', genres: [], reviews: [] };
const book = (goodreadsId?: string): QueuedFeelBook => ({
  title: `Secret Title ${goodreadsId}`,
  authors: ['A. Writer'],
  description: null,
  genres: [],
  audibleId: null,
  own: true,
  ...(goodreadsId ? { goodreadsId } : {}),
});

describe('GoodreadsReviewsService', () => {
  const debug = vi.spyOn(Logger.prototype, 'debug');
  const warn = vi.spyOn(Logger.prototype, 'warn');

  beforeEach(() => {
    debug.mockReset().mockImplementation(() => undefined);
    warn.mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => vi.useRealTimers());

  function setup() {
    const cache = new MemoryDiscoverCache();
    const bookPage = vi.fn<(id: string) => Promise<GoodreadsBookPage>>().mockResolvedValue(full);
    const enabled = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const onSaved = vi.fn<(book: QueuedFeelBook) => Promise<void>>().mockResolvedValue(undefined);
    const service = new GoodreadsReviewsService(cache, { bookPage }, enabled);
    const run = async (books: QueuedFeelBook[]) => {
      const before = finished();
      service.warm(books, onSaved);
      // Not vi.waitFor, which moves a faked clock.
      await settle();
      expect(finished()).toBe(before + 1);
    };
    const asked = () => bookPage.mock.calls.map(([id]) => id);
    const count = async () => (await cache.get<{ asked: number }>('feel', 'goodreads-pages', utcDay(Date.now())))?.asked ?? 0;
    const waiting = async () =>
      ((await cache.get<QueuedFeelBook[]>('feel', 'goodreads-waiting', 'next')) ?? []).map(({ goodreadsId }) => goodreadsId);
    /** Runs what is due, if anything. */
    const resume = async (reviews = service) => {
      const before = finished();
      reviews.resume(onSaved);
      await settle();
      return finished() - before;
    };
    const restarted = () => new GoodreadsReviewsService(cache, { bookPage }, enabled);
    return { cache, bookPage, enabled, onSaved, service, run, asked, count, waiting, resume, restarted };
  }
  const finished = () => [...debug.mock.calls, ...warn.mock.calls].filter(([line]) => /\[(end|fail)\]/.test(String(line))).length;

  it('downloads the missing pages in the order given, and tells of each with reviews', async () => {
    const { cache, bookPage, onSaved, run, asked, count, service } = setup();
    await saveBookPage(cache, '2', full);
    bookPage.mockImplementation((id) => Promise.resolve(id === '3' ? empty : full));
    await run([book('1'), book('2'), book('3'), book(), book('not-an-id'), book('1234567890123'), book('1'), book('4')]);
    expect(asked()).toEqual(['1', '3', '4']);
    expect(onSaved.mock.calls.map(([{ goodreadsId }]) => goodreadsId)).toEqual(['1', '4']);
    expect(await count()).toBe(3);
    expect((await service.saved(['1', '3'])).get('1')).toMatchObject({ genres: ['Fantasy'], reviews: full.reviews });
  });

  it('saves an empty answer once', async () => {
    const { bookPage, onSaved, run, service } = setup();
    bookPage.mockResolvedValue(empty);
    await run([book('1')]);
    service.warm([book('1')], onSaved);
    await settle();
    expect(bookPage).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('charges the day before the request and stops at its limit', async () => {
    const { cache, bookPage, run, asked, count } = setup();
    const day = utcDay(Date.now());
    await cache.set('feel', 'goodreads-pages', day, { asked: GOODREADS_REVIEW_PAGES_PER_DAY - 1 });
    bookPage.mockImplementationOnce(async () => {
      expect(await count()).toBe(GOODREADS_REVIEW_PAGES_PER_DAY);
      return full;
    });
    await run([book('1'), book('2')]);
    expect(asked()).toEqual(['1']);
    expect(await count()).toBe(GOODREADS_REVIEW_PAGES_PER_DAY);
  });

  it('asks for nothing once Goodreads is off', async () => {
    const { enabled, run, asked, count } = setup();
    enabled.mockResolvedValueOnce(true).mockResolvedValue(false);
    await run([book('1'), book('2')]);
    expect(asked()).toEqual(['1']);
    expect(await count()).toBe(1);
  });

  it('ends at a refusal without marking the page, and only skips a book whose page cannot be read', async () => {
    const { cache, bookPage, run, asked, service } = setup();
    bookPage
      .mockRejectedValueOnce(new DiscoverSourceError('Goodreads page is unavailable', 'lookup'))
      .mockResolvedValueOnce(full)
      .mockRejectedValueOnce(new DiscoverSourceError('Goodreads refused the request', 'source', true));
    await run([book('1'), book('2'), book('3'), book('4')]);
    expect(asked()).toEqual(['1', '2', '3']);
    expect([...(await service.saved(['1', '2', '3'])).keys()]).toEqual(['2']);
    expect(await cache.get('feel', 'goodreads-page-failed', '3')).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('error="Goodreads refused the request"'));
  });

  it('looks again just before a download, as the similar-books job may have saved the page', async () => {
    const { cache, bookPage, onSaved, run, asked } = setup();
    bookPage.mockImplementationOnce(async () => {
      await saveBookPage(cache, '2', full);
      await saveBookPage(cache, '3', empty);
      return full;
    });
    await run([book('1'), book('2'), book('3')]);
    expect(asked()).toEqual(['1']);
    expect(onSaved.mock.calls.map(([{ goodreadsId }]) => goodreadsId)).toEqual(['1', '2']);
  });

  it('returns at once, and one fill also fetches the books added while it runs', async () => {
    const { cache, bookPage, onSaved, service, asked, waiting } = setup();
    const pending = Promise.withResolvers<GoodreadsBookPage>();
    bookPage.mockReturnValueOnce(pending.promise);
    service.warm([book('1')], onSaved);
    await vi.waitFor(() => expect(asked()).toEqual(['1']));
    service.warm([book('2')], onSaved);
    await vi.waitFor(async () => expect(await waiting()).toEqual(['2', '1']));
    pending.resolve(full);
    await vi.waitFor(() => expect(finished()).toBe(1));
    expect(asked()).toEqual(['1', '2']);
    expect(await waiting()).toEqual([]);
    expect(await cache.get('feel', 'goodreads-waiting', 'next')).toEqual([]);
  });

  it('goes on when telling of a saved page fails', async () => {
    const { onSaved, run, asked } = setup();
    onSaved.mockRejectedValueOnce(new Error('queue is down'));
    await run([book('1'), book('2')]);
    expect(asked()).toEqual(['1', '2']);
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it('ends with one warning, without review text, when the store fails, and can run again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { cache, bookPage, run, asked } = setup();
    bookPage.mockImplementationOnce(() => {
      vi.spyOn(cache, 'set').mockRejectedValueOnce(Object.assign(new Error('Failed query, params: A secret opinion'), { name: 'DrizzleQueryError' }));
      return Promise.resolve(full);
    });
    await run([book('1')]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=DrizzleQueryError'));
    expect(String(warn.mock.calls[0][0])).not.toMatch(/secret/i);
    vi.setSystemTime(Date.now() + HOUR);
    await run([book('1')]);
    expect(asked()).toEqual(['1', '1']);
  });

  it('logs one start and one end with counts and no titles', async () => {
    const { run } = setup();
    await run([book('1'), book('2')]);
    const lines = debug.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      expect.stringMatching(/^\[discover\.goodreads_reviews\] \[start\] books=2 /),
      expect.stringMatching(
        /^\[discover\.goodreads_reviews\] \[end\] books=2 durationMs=\d+ downloaded=2 withReviews=2 skipped=0 notQueued=0 stopped=no /,
      ),
    ]);
    expect(lines.join()).not.toMatch(/secret/i);
  });

  it('does nothing for books without a Goodreads ID', () => {
    const { service, onSaved, enabled } = setup();
    service.warm([book()], onSaved);
    expect(debug).not.toHaveBeenCalled();
    expect(enabled).not.toHaveBeenCalled();
  });

  describe('failed pages', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-28T12:00:00Z')));

    it.each<[string, () => Promise<GoodreadsBookPage>]>([
      ['a 404', () => Promise.reject(new GoodreadsPageError('Goodreads page is unavailable', 'lookup', 'gone'))],
      ['a page about another book', () => Promise.resolve({ ...empty, problem: 'other book' })],
    ])('skips %s for 30 days', async (_, answer) => {
      const { cache, bookPage, run, asked, waiting, service, onSaved } = setup();
      bookPage.mockImplementationOnce(answer);
      await run([book('1'), book('2')]);
      expect(await cache.get('feel', 'goodreads-page-failed', '1')).toEqual({ failedAt: Date.now(), until: Date.now() + 30 * DAY });
      expect((await service.saved(['1'])).size).toBe(0);
      expect(await waiting()).toEqual([]);

      vi.setSystemTime(Date.now() + 29 * DAY);
      service.warm([book('1')], onSaved);
      await settle();
      expect(asked()).toEqual(['1', '2']);
      vi.setSystemTime(Date.now() + DAY);
      await run([book('1')]);
      expect(asked()).toEqual(['1', '2', '1']);
    });

    it.each<[string, () => Promise<GoodreadsBookPage>]>([
      ['an unreadable page', () => Promise.resolve(unreadable)],
      ['another failure of the page', () => Promise.reject(new DiscoverSourceError('Goodreads response exceeds the size limit', 'lookup'))],
    ])('skips %s for one day, and then asks again without a build', async (_, answer) => {
      const { bookPage, run, asked, waiting, resume } = setup();
      bookPage.mockImplementationOnce(answer);
      await run([book('1'), book('2')]);
      expect(asked()).toEqual(['1', '2']);
      expect(await waiting()).toEqual(['1']);
      vi.setSystemTime(Date.now() + DAY - 1);
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + 1);
      await resume();
      expect(asked()).toEqual(['1', '2', '1']);
      expect(await waiting()).toEqual([]);
    });

    it('skips a page that timed out or gave a 500 for one day, and goes on with the others after an hour', async () => {
      const { bookPage, run, asked, resume } = setup();
      bookPage.mockRejectedValueOnce(new GoodreadsPageError('Goodreads page is unavailable', 'source', 'failed'));
      await run([book('1'), book('2')]);
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + HOUR);
      await resume();
      expect(asked()).toEqual(['1', '2']);
      vi.setSystemTime(Date.now() + 22 * HOUR);
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + HOUR);
      await resume();
      expect(asked()).toEqual(['1', '2', '1']);
    });

    it('keeps the work ID of an unreadable page, and lets a page saved later win over the mark', async () => {
      const { cache, bookPage, onSaved, run, resume, asked, waiting, restarted } = setup();
      bookPage.mockResolvedValueOnce(unreadable);
      await run([book('1')]);
      expect(await cache.get('goodreads-work', 'www.goodreads.com', '1@2')).toBe('42');
      await saveBookPage(cache, '1', full);
      await resume(restarted());
      expect(asked()).toEqual(['1']);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(await waiting()).toEqual([]);
    });

    it('ends the day at three unreadable pages in a row, with one warning', async () => {
      const { bookPage, onSaved, run, asked, resume, service } = setup();
      bookPage.mockImplementation((id) => Promise.resolve(id === '3' ? full : unreadable));
      await run(['1', '2', '3', '4', '5', '6', '7'].map(book));
      expect(asked()).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=UnreadablePages'));

      vi.setSystemTime(new Date('2026-12-28T23:59:59Z'));
      expect(await resume()).toBe(0);
      service.warm([book('8')], onSaved);
      await settle();
      expect(asked()).toHaveLength(6);
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      bookPage.mockResolvedValue(full);
      await resume();
      expect(asked().slice(6)).toEqual(['8', '7']);
    });
  });

  describe('resume', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-28T12:00:00Z')));
    const spent = { asked: GOODREADS_REVIEW_PAGES_PER_DAY - 1 };

    it('goes on the next day after the cap, with no build', async () => {
      const { cache, onSaved, run, asked, waiting, resume } = setup();
      await cache.set('feel', 'goodreads-pages', '2026-12-28', spent);
      await run([book('1'), book('2'), book('3')]);
      expect(await waiting()).toEqual(['2', '3']);
      vi.setSystemTime(new Date('2026-12-28T23:59:00Z'));
      expect(await resume()).toBe(0);
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      expect(await resume()).toBe(1);
      expect(asked()).toEqual(['1', '2', '3']);
      expect(onSaved).toHaveBeenCalledTimes(3);
      expect(await waiting()).toEqual([]);
    });

    it('goes on from the saved list after a restart', async () => {
      const { cache, run, asked, resume, restarted } = setup();
      await cache.set('feel', 'goodreads-pages', '2026-12-28', spent);
      await run([book('1'), book('2')]);
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      await resume(restarted());
      expect(asked()).toEqual(['1', '2']);
    });

    it('reads the store once when nothing waits, and then stays quiet until a build', async () => {
      const { cache, resume, run, asked } = setup();
      const get = vi.spyOn(cache, 'get');
      expect(await resume()).toBe(0);
      expect(await resume()).toBe(0);
      expect(get).toHaveBeenCalledTimes(1);
      expect(debug).not.toHaveBeenCalled();
      await run([book('1')]);
      expect(asked()).toEqual(['1']);
    });

    it('waits an hour while Goodreads is off or refuses', async () => {
      const { enabled, bookPage, run, asked, resume } = setup();
      enabled.mockResolvedValueOnce(false);
      await run([book('1')]);
      vi.setSystemTime(Date.now() + HOUR - 1);
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + 1);
      bookPage.mockRejectedValueOnce(new DiscoverSourceError('Goodreads refused the request', 'source', true));
      expect(await resume()).toBe(1);
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + HOUR);
      await resume();
      expect(asked()).toEqual(['1', '1']);
    });

    it('writes the waiting list when books are added and when the fill ends, not for each page', async () => {
      const { cache, run } = setup();
      const set = vi.spyOn(cache, 'set');
      await run([book('1'), book('2'), book('3')]);
      expect(set.mock.calls.filter(([, domain]) => domain === 'goodreads-waiting')).toHaveLength(2);
    });

    it('warns without text when the books cannot be added, and throws nothing', async () => {
      const { cache, service, onSaved } = setup();
      vi.spyOn(cache, 'set').mockRejectedValueOnce(new Error('params: Secret Title'));
      service.warm([book('1')], onSaved);
      await settle();
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.goodreads_waiting] [fail] books=1 '));
      expect(String(warn.mock.calls[0][0])).not.toMatch(/secret/i);
    });
  });

  describe('stops', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-28T12:00:00Z')));

    it('fetches the books behind three that can never be read, though each build puts those in front', async () => {
      const { bookPage, service, onSaved, asked } = setup();
      const bad = ['1', '2', '3'];
      const good = Array.from({ length: 40 }, (_, i) => String(100 + i));
      bookPage.mockImplementation((id) => Promise.resolve(bad.includes(id) ? unreadable : full));
      for (let day = 0; day < 3; day++) {
        service.warm([...bad, ...good].map(book), onSaved);
        await settle();
        vi.setSystemTime(Date.now() + DAY);
      }
      expect(asked()).toEqual([...bad, ...good, ...bad, ...bad]);
      expect((await service.saved(good)).size).toBe(40);
    });

    it('counts unreadable pages in a row within one fill only', async () => {
      const { bookPage, run, asked } = setup();
      const failed = new DiscoverSourceError('Goodreads page is unavailable', 'lookup');
      bookPage.mockImplementation((id) => (id === '3' ? Promise.reject(failed) : Promise.resolve(unreadable)));
      await run(['1', '2', '3', '4', '5'].map(book));
      await run(['6', '7'].map(book));
      expect(asked()).toEqual(['1', '2', '3', '4', '5', '6', '7']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('gives the page back and warns of nothing when the budget sends no request', async () => {
      const { cache, bookPage, run, asked, count, waiting, resume } = setup();
      bookPage.mockRejectedValueOnce(new GoodreadsPageError('Goodreads is paused', 'source', 'not sent', true));
      await run([book('1'), book('2')]);
      expect(await count()).toBe(0);
      expect(await cache.get('feel', 'goodreads-page-failed', '1')).toBeUndefined();
      expect(await waiting()).toEqual(['1', '2']);
      expect(warn).not.toHaveBeenCalled();
      expect(await resume()).toBe(0);
      vi.setSystemTime(Date.now() + HOUR);
      await resume();
      expect(asked()).toEqual(['1', '1', '2']);
    });

    it('rests until the day after the one whose pages were spent, also when midnight passes meanwhile', async () => {
      const { cache, run, asked, resume } = setup();
      vi.setSystemTime(new Date('2026-12-28T23:59:59Z'));
      await cache.set('feel', 'goodreads-pages', '2026-12-28', { asked: GOODREADS_REVIEW_PAGES_PER_DAY - 1 });
      const get = cache.get.bind(cache);
      let reads = 0;
      vi.spyOn(cache, 'get').mockImplementation(async (kind, domain, key) => {
        const value = await get(kind, domain, key);
        // The second look at the count finds it spent; the clock turns just after.
        if (domain === 'goodreads-pages' && ++reads === 2) vi.setSystemTime(new Date('2026-12-29T00:00:01Z'));
        return value as never;
      });
      await run([book('1'), book('2')]);
      expect(asked()).toEqual(['1']);
      await resume();
      expect(asked()).toEqual(['1', '2']);
    });
  });
});
