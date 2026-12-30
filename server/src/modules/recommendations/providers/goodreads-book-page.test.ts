import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { parseGoodreadsBookPage, saveBookPage, savedBookPages } from './goodreads-book-page';

const LONG = 'A long and thoughtful opinion about the people, the place and the pace of this book.';
const WORK = '"__typename":"Work","id":"kca://work/1","legacyId":42}';

const review = (id: string, over: Record<string, unknown> = {}) => ({
  __typename: 'Review',
  id,
  creator: { __ref: 'User:1' },
  spoilerStatus: false,
  text: LONG,
  rating: 5,
  likeCount: 1,
  ...over,
});

function page(state: unknown): string {
  return `<html>{${WORK}<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { apolloState: state } } })}</script></html>`;
}

const MAIN = {
  ROOT_QUERY: { 'getBookByLegacyId({"legacyId":"7"})': { __ref: 'Book:main' } },
  'Book:main': { __typename: 'Book', legacyId: 7 },
};
const reviews = (...rows: Record<string, unknown>[]) => page({ ...MAIN, ...Object.fromEntries(rows.map((row, index) => [`Review:${index}`, row])) });

describe('parseGoodreadsBookPage', () => {
  it('reads the work ID, genres and usable reviews of the saved page, most liked first', () => {
    const { workId, genres, reviews } = parseGoodreadsBookPage(
      readFileSync(join(__dirname, '__fixtures__/goodreads-book-way-of-kings.html'), 'utf8'),
    );
    expect(workId).toBe('8134945');
    expect(genres.slice(0, 2)).toEqual(['Fantasy', 'Fiction']);
    expect(genres.length).toBeLessThanOrEqual(15);
    expect(reviews.length).toBeGreaterThan(20);
    expect(reviews.length).toBeLessThanOrEqual(30);
    expect(reviews.every(({ text, rating }) => text.length >= 80 && rating > 0)).toBe(true);
    expect(reviews.map(({ likes }) => likes)).toEqual(reviews.map(({ likes }) => likes).sort((a, b) => b - a));
    expect(reviews[0].id).toMatch(/^kca:\/\/review:goodreads\//);
    expect(Object.keys(reviews[0]).sort()).toEqual(['id', 'likes', 'rating', 'text']);
  });

  it('skips reviews that are short, unrated, marked as a spoiler or malformed', () => {
    const html = reviews(
      review('kept'),
      review('short', { text: 'Loved it.' }),
      review('unrated', { rating: 0 }),
      review('odd rating', { rating: 11 }),
      review('spoiler', { spoilerStatus: true }),
      review('no text', { text: null }),
      review('', {}),
      { ...review('other type'), __typename: 'Comment' },
    );
    expect(parseGoodreadsBookPage(html).reviews).toEqual([{ id: 'kept', text: LONG, rating: 5, likes: 1 }]);
  });

  it('keeps the 30 most liked reviews', () => {
    const html = reviews(...Array.from({ length: 40 }, (_, i) => review(`r${i}`, { likeCount: i })));
    const found = parseGoodreadsBookPage(html).reviews;
    expect(found).toHaveLength(30);
    expect([found[0].id, found[29].id]).toEqual(['r39', 'r10']);
  });

  it('takes at most 15 genres, from the main book only', () => {
    const genre = (name: unknown) => ({ genre: { name } });
    const html = page({
      ROOT_QUERY: { 'getBookByLegacyId({"legacyId":"7"})': { __ref: 'Book:main' } },
      'Book:other': { __typename: 'Book', bookGenres: [genre('Romance')] },
      'Book:main': {
        __typename: 'Book',
        bookGenres: [genre('Sci &amp; Fi'), genre(7), null, ...Array.from({ length: 20 }, (_, i) => genre(`G${i}`))],
      },
    });
    const { genres } = parseGoodreadsBookPage(html);
    expect(genres).toHaveLength(15);
    expect(genres.slice(0, 2)).toEqual(['Sci & Fi', 'G0']);
  });

  it('gives an empty answer for a readable page without usable reviews', () => {
    expect(parseGoodreadsBookPage(reviews(), '7')).toEqual({ workId: '42', genres: [], reviews: [] });
  });

  it('finds the main book among other queries', () => {
    const { ROOT_QUERY, ...books } = MAIN;
    const html = page({ ROOT_QUERY: { 'getBookLists({})': { __typename: 'Lists' }, ...ROOT_QUERY }, ...books, 'Review:1': review('kept') });
    expect(parseGoodreadsBookPage(html).reviews).toHaveLength(1);
  });

  it('gives genres and review ids the database can read back', () => {
    const name = `${'g'.repeat(59)}😀`;
    const html = page({ ...MAIN, 'Book:main': { ...MAIN['Book:main'], bookGenres: [{ genre: { name } }] }, 'Review:1': review('a\0b\uD83D') });
    expect(parseGoodreadsBookPage(html)).toMatchObject({ genres: ['g'.repeat(59)], reviews: [{ id: 'ab' }] });
  });

  it('gives no reviews of a page about another book than asked', () => {
    expect(parseGoodreadsBookPage(reviews(review('kept')), '8')).toEqual({ workId: '42', genres: [], reviews: [], problem: 'other book' });
  });

  it('still gives the work ID of a page whose main book is not found', () => {
    const empty = { workId: '42', genres: [], reviews: [], problem: 'unreadable' };
    expect(parseGoodreadsBookPage(`<html>{${WORK}</html>`)).toEqual(empty);
    expect(parseGoodreadsBookPage(`{${WORK}<script id="__NEXT_DATA__">{not json</script>`)).toEqual(empty);
    for (const state of [
      null,
      [],
      'text',
      { 'Review:1': null, ROOT_QUERY: { getBook: 3 } },
      { ROOT_QUERY: { getBook: { __ref: 'gone' } } },
      { 'Review:1': review('kept') },
    ]) {
      expect(parseGoodreadsBookPage(page(state))).toEqual(empty);
    }
    expect(parseGoodreadsBookPage('')).toEqual({ ...empty, workId: null });
  });

  it('survives a review of thousands of nested tags', () => {
    const html = reviews(review('deep', { text: '<b>'.repeat(6_600) }), review('kept'));
    expect(parseGoodreadsBookPage(html).reviews.map(({ id }) => id)).toEqual(['kept']);
  });
});

describe('saved Goodreads book pages', () => {
  it('saves the work ID for the similar-books job, and the genres and reviews by book ID', async () => {
    const cache = new MemoryDiscoverCache();
    const found = { genres: ['Fantasy'], reviews: [{ id: 'r', text: LONG, rating: 4, likes: 2 }] };
    await saveBookPage(cache, '7', { workId: '42', ...found });
    expect(await cache.get('goodreads-work', 'www.goodreads.com', '7@2')).toBe('42');
    expect(await cache.get('feel', 'goodreads-page', '7')).toEqual({ savedAt: expect.any(Number), ...found });
    expect(await cache.get('feel', 'goodreads-page', 'reviews:7')).toBe(true);
    expect((await savedBookPages(cache, ['7', '8'])).get('7')).toMatchObject(found);
  });

  it('saves only the work ID of a page without its data', async () => {
    const cache = new MemoryDiscoverCache();
    await saveBookPage(cache, '7', parseGoodreadsBookPage(`<html>{${WORK}</html>`));
    expect(await cache.get('goodreads-work', 'www.goodreads.com', '7@2')).toBe('42');
    expect((await savedBookPages(cache, ['7'])).size).toBe(0);
    expect(await cache.get('feel', 'goodreads-page', 'reviews:7')).toBeUndefined();
  });

  it('replaces saved genres and reviews only with newer ones, each on its own', async () => {
    const cache = new MemoryDiscoverCache();
    const old = [{ id: 'old', text: LONG, rating: 4, likes: 2 }];
    const newer = [{ id: 'new', text: LONG, rating: 5, likes: 3 }];
    const saved = async () => (await savedBookPages(cache, ['7'])).get('7');
    await saveBookPage(cache, '7', { workId: '42', genres: ['Fantasy'], reviews: old });
    await saveBookPage(cache, '7', { workId: '42', genres: ['Horror'], reviews: [] });
    expect(await saved()).toMatchObject({ genres: ['Horror'], reviews: old });
    expect(await cache.get('feel', 'goodreads-page', 'reviews:7')).toBe(true);
    await saveBookPage(cache, '7', { workId: '42', genres: [], reviews: newer });
    expect(await saved()).toMatchObject({ genres: ['Horror'], reviews: newer });
  });

  it('saves no work ID when the page has none', async () => {
    const cache = new MemoryDiscoverCache();
    await saveBookPage(cache, '7', { workId: null, genres: [], reviews: [] });
    expect(await cache.get('goodreads-work', 'www.goodreads.com', '7@2')).toBeUndefined();
    expect((await savedBookPages(cache, ['7'])).has('7')).toBe(true);
    expect(await cache.get('feel', 'goodreads-page', 'reviews:7')).toBe(false);
  });
});
