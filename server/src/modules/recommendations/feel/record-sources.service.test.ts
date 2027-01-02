import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GuardianOpinion } from '../opinions/opinion-sources';
import { workKey } from '../pipeline/work-identity';
import { NO_MORE_TEXT, SAVED_REVIEWS_VERSION, type ReaderReview } from './reader-reviews';
import { RecordSourcesService } from './record-sources.service';
import { recordText } from './record-text';

const book = { title: 'Chrysalis', authors: ['RinoZ'], description: null, genres: [], audibleId: null };
const reviews: ReaderReview[] = [
  { id: '7', text: 'A secret opinion about the people, the place and the long slow middle of this book.', rating: 4.5, likes: 3 },
];

function service() {
  const store = new Map<string, unknown>();
  const cache = {
    get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
    removeDue: vi.fn(() => Promise.resolve()),
  };
  const getMany = vi.fn((kind: string, domain: string, keys: string[]) =>
    Promise.resolve(new Map(keys.flatMap((key) => (store.has(`${kind}:${domain}:${key}`) ? [[key, store.get(`${kind}:${domain}:${key}`)]] : [])))),
  );
  const npr = { forBook: vi.fn(() => Promise.resolve<GuardianOpinion[]>([])) };
  return { getMany, sources: new RecordSourcesService({ ...cache, getMany } as never, npr as never), cache, store, npr };
}

afterEach(() => vi.restoreAllMocks());

describe('RecordSourcesService', () => {
  it('gives back the Hardcover reviews it saved for a book', async () => {
    const { sources, store } = service();
    expect(await sources.saveHardcover(book, reviews)).toBe(true);
    expect(store.get(`feel:hardcover-reviews:${workKey(book)}`)).toEqual({
      savedAt: expect.any(Number),
      reviews,
      version: SAVED_REVIEWS_VERSION,
    });
    expect(await sources.forBook(book)).toEqual({ ...NO_MORE_TEXT, hardcover: reviews });
  });

  it('gives nothing for a book with nothing saved', async () => {
    expect(await service().sources.forBook(book)).toEqual(NO_MORE_TEXT);
  });

  it('saves an empty answer', async () => {
    const { sources, store } = service();
    await sources.saveHardcover(book, reviews);
    await sources.saveHardcover(book, []);
    expect(store.get(`feel:hardcover-reviews:${workKey(book)}`)).toEqual({
      savedAt: expect.any(Number),
      reviews: [],
      version: SAVED_REVIEWS_VERSION,
    });
  });

  it('keeps short Hardcover reviews for the page but gives the AI the same text without them', async () => {
    const { sources } = service();
    const short: ReaderReview = { id: '8', text: 'Loved it.', rating: 5, likes: 1 };
    await sources.saveHardcover(book, reviews);
    const longOnly = await sources.forBook(book);
    await sources.saveHardcover(book, [...reviews, short]);
    const withShort = await sources.forBook(book);
    expect(withShort).toEqual(longOnly);
    expect(recordText(book.description, undefined, withShort)).toEqual(recordText(book.description, undefined, longOnly));
  });

  it('gives a book with only short Hardcover reviews no Hardcover text for its record', async () => {
    const { sources } = service();
    await sources.saveHardcover(book, [{ id: '8', text: 'Loved it.', rating: 5, likes: 1 }]);
    expect((await sources.forBook(book)).hardcover).toEqual([]);
    expect(await sources.withText([book])).toEqual(new Map());
  });

  it('gives a source nothing and warns once, without its text, when its read fails', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { sources, cache } = service();
    cache.get.mockRejectedValueOnce(new SyntaxError('Unexpected token in "A secret opinion"'));
    expect(await sources.forBook(book)).toEqual(NO_MORE_TEXT);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        new RegExp(`^\\[discover\\.record_source_read\\] \\[fail\\] workKey=${workKey(book)} source=hardcover .*errorClass=SyntaxError `),
      ),
    );
    expect(warn.mock.calls[0][0]).not.toContain('secret opinion');
  });

  it('logs a failed save without the review text, and says it did not save', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { sources, cache } = service();
    cache.set.mockRejectedValue(Object.assign(new Error('Failed query, params: A secret opinion'), { name: 'DrizzleQueryError' }));
    await expect(sources.saveHardcover(book, reviews)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=DrizzleQueryError'));
    expect(warn.mock.calls[0][0]).not.toContain('secret opinion');
  });

  describe('Goodreads', () => {
    const listed = { ...book, goodreadsId: '7' };
    const page = { savedAt: 1, genres: ['Fantasy'], reviews };

    it('gives the reviews and genres of the book page in one read', async () => {
      const { sources, cache, store } = service();
      store.set('feel:goodreads-page:7', page);
      expect(await sources.forBook(listed)).toEqual({ ...NO_MORE_TEXT, goodreads: reviews, genres: ['Fantasy'] });
      expect(cache.get.mock.calls.filter(([, domain]) => domain === 'goodreads-page')).toHaveLength(1);
      expect(await sources.forBook(book)).toEqual(NO_MORE_TEXT);
    });

    it('keeps the other sources when its read fails', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sources, cache } = service();
      await sources.saveHardcover(listed, reviews);
      const read = cache.get.getMockImplementation()!;
      cache.get.mockImplementation((kind, domain, key) =>
        domain === 'goodreads-page' ? Promise.reject(new Error('down')) : read(kind, domain, key),
      );
      expect(await sources.forBook(listed)).toEqual({ ...NO_MORE_TEXT, hardcover: reviews });
    });
  });

  describe('NPR', () => {
    const writeup: GuardianOpinion = {
      excerpt: 'NPR staff loved it',
      review: { source: 'npr', title: 'Books We Love', url: 'https://example.com', stars: null, publishedAt: '2026-12-01' },
    };

    it('gives the saved write-ups as critics', async () => {
      const { sources, npr } = service();
      npr.forBook.mockResolvedValue([writeup]);
      const more = await sources.forBook({ ...book, audibleId: 'b0abc' });
      expect(more).toEqual({ ...NO_MORE_TEXT, critics: [writeup] });
      expect(npr.forBook).toHaveBeenCalledExactlyOnceWith({ title: 'Chrysalis', author: 'RinoZ', audibleId: 'B0ABC' });
      expect(recordText(null, undefined, more)).toMatchObject({ critics: ['NPR staff loved it'], from: ['npr'] });
    });

    it('gives the rest without them when their read fails', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sources, npr } = service();
      await sources.saveHardcover(book, reviews);
      npr.forBook.mockRejectedValue(new Error('down'));
      expect(await sources.forBook(book)).toEqual({ ...NO_MORE_TEXT, hardcover: reviews });
    });

    it('is not asked book by book in the bulk read', async () => {
      const { sources, npr } = service();
      await sources.withText([book]);
      expect(npr.forBook).not.toHaveBeenCalled();
    });
  });

  describe('Kirkus and Book Marks', () => {
    const opinion = (source: 'npr' | 'kirkus' | 'bookmarks'): GuardianOpinion => ({
      excerpt: `${source} text`,
      review: { source, title: 'Chrysalis', url: `https://${source}.test`, stars: null, publishedAt: '' },
    });
    const critics = {
      forBook: vi.fn(() => Promise.resolve([opinion('kirkus'), opinion('bookmarks')])),
      withText: vi.fn(() => Promise.resolve(new Map([[workKey(book), ['kirkus', 'bookmarks']]]))),
    };
    const withCritics = () => {
      const { cache, getMany, npr } = service();
      npr.forBook.mockResolvedValue([opinion('npr')]);
      return new RecordSourcesService({ ...cache, getMany } as never, npr as never, critics as never);
    };

    it("adds their saved pages after NPR's, and a record names both", async () => {
      const more = await withCritics().forBook({ ...book, audibleId: 'b0abc' });
      expect(more).toEqual({ ...NO_MORE_TEXT, critics: [opinion('npr'), opinion('kirkus'), opinion('bookmarks')] });
      expect(critics.forBook).toHaveBeenCalledWith({ title: 'Chrysalis', author: 'RinoZ', audibleId: 'B0ABC' });
      expect(recordText(null, undefined, more).from).toEqual(['npr', 'kirkus', 'bookmarks']);
    });

    it('names both in one bulk read, once per book', async () => {
      const sources = withCritics();
      expect(await sources.withText([book, book])).toEqual(new Map([[workKey(book), ['kirkus', 'bookmarks']]]));
      expect(critics.withText).toHaveBeenCalledTimes(1);
    });
  });

  it('gives the saved Reddit comments as threads, best first', async () => {
    const { sources, store } = service();
    store.set(`feel:thread-words:${workKey(book)}`, {
      comments: [
        { id: 'c1', text: 'Try Chrysalis', score: 9 },
        { id: 'c2', text: 'Chrysalis drags', score: 2 },
      ],
    });
    expect(await sources.forBook(book)).toEqual({ ...NO_MORE_TEXT, threads: ['Try Chrysalis', 'Chrysalis drags'] });
    expect(await sources.withText([book])).toEqual(new Map([[workKey(book), ['reddit']]]));
  });

  describe('withText', () => {
    const other = { ...book, title: 'Other', goodreadsId: '8' };
    const listed = { ...book, goodreadsId: '7' };

    it('names the saved sources with text of each book, reading each source once', async () => {
      const { sources, getMany, store } = service();
      store.set('feel:goodreads-page:7', { savedAt: 1, genres: [], reviews });
      store.set('feel:goodreads-page:8', { savedAt: 1, genres: ['Fantasy'], reviews: [] });
      await sources.saveHardcover(book, reviews);
      expect(await sources.withText([listed, other, listed])).toEqual(new Map([[workKey(book), ['hardcover', 'goodreads']]]));
      expect(getMany).toHaveBeenCalledTimes(3);
    });

    it('names nothing of a source whose read fails, and warns without its text', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sources, getMany } = service();
      getMany.mockRejectedValue(new SyntaxError('Unexpected token in "A secret opinion"'));
      expect(await sources.withText([listed])).toEqual(new Map());
      expect(warn).toHaveBeenCalledTimes(3);
      expect(warn.mock.calls.join()).not.toContain('secret opinion');
    });
  });
});
