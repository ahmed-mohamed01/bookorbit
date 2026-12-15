import { describe, expect, it } from 'vitest';

import lists from './__fixtures__/hardcover-lists.json';
import trendingBooks from './__fixtures__/hardcover-trending-books.json';
import trendingIds from './__fixtures__/hardcover-trending-ids.json';
import { parseHardcoverLists, parseHardcoverTrending, readHardcoverBook, readTrendingIds } from './hardcover-lists.parser';

const now = new Date('2026-12-14T10:00:00Z');

describe('readTrendingIds', () => {
  it('keeps the ranked order', () => {
    expect(readTrendingIds(trendingIds)?.slice(0, 3)).toEqual([1011, 1010, 1009]);
  });

  it.each([
    ['an error', { data: { books_trending: { ids: [1], error: 'slow down' } } }],
    ['no ids', { data: { books_trending: {} } }],
    ['no data', { errors: [{ message: 'denied' }] }],
  ])('reads nothing from %s', (_name, body) => {
    expect(readTrendingIds(body)).toBeNull();
  });

  it('drops ids that are not book ids', () => {
    expect(readTrendingIds({ data: { books_trending: { ids: [1, '2', -3, 1.5, 4] } } })).toEqual([1, 4]);
  });
});

describe('parseHardcoverTrending', () => {
  it('lists the books in trending order with their series and covers', () => {
    const list = parseHardcoverTrending(trendingBooks, readTrendingIds(trendingIds)!, now)!;

    expect(list).toMatchObject({
      listId: 'hardcover:trending',
      source: 'hardcover',
      title: 'Hardcover: trending this month',
      lane: null,
      year: null,
      publishedAt: '2026-12-14T10:00:00.000Z',
      url: 'https://hardcover.app/trending/month',
    });
    expect(list.books.map(({ title }) => title)).toEqual([
      'The Martian',
      'Tomorrow, and Tomorrow, and Tomorrow',
      'Iron Flame',
      'The Hobbit',
      'Mistborn: The Final Empire',
      'Dungeon Crawler Carl',
      'Babel',
      'The Name of the Wind',
      'Piranesi',
      'Fourth Wing',
      'Project Hail Mary',
      'The Way of Kings',
    ]);
    expect(list.books[2]).toEqual({
      title: 'Iron Flame',
      authors: ['Rebecca Yarros'],
      seriesName: 'The Empyrean',
      seriesIndex: '2',
      coverUrl: 'https://assets.hardcover.app/edition/2009/cover.jpg',
    });
  });

  it('leaves out narrators and a missing cover', () => {
    const books = parseHardcoverTrending(trendingBooks, readTrendingIds(trendingIds)!, now)!.books;
    expect(books.find(({ title }) => title === 'Project Hail Mary')?.authors).toEqual(['Andy Weir']);
    expect(books.find(({ title }) => title === 'Piranesi')).not.toHaveProperty('coverUrl');
  });

  it('reads nothing when too few books can be read', () => {
    expect(parseHardcoverTrending(trendingBooks, [1000, 1001, 4040], now)).toBeNull();
    expect(parseHardcoverTrending({ data: {} }, readTrendingIds(trendingIds)!, now)).toBeNull();
  });
});

describe('readHardcoverBook', () => {
  it.each([
    ['an http cover', { image: { url: 'http://example.com/a.jpg' } }],
    ['a cover that is not a string', { image: { url: 42 } }],
  ])('drops %s', (_name, extra) => {
    const book = readHardcoverBook({ title: 'One', cached_contributors: [{ author: { name: 'A' }, contribution: null }], ...extra });
    expect(book).toEqual({ title: 'One', authors: ['A'], seriesName: null, seriesIndex: null });
  });

  it('counts a contribution named Author as the author', () => {
    const book = readHardcoverBook({ title: 'One', cached_contributors: [{ author: { name: 'A' }, contribution: 'Author' }] });
    expect(book?.authors).toEqual(['A']);
  });
});

describe('parseHardcoverLists', () => {
  it('keeps the lists with enough books and a usable address', () => {
    const parsed = parseHardcoverLists(lists)!;

    expect(parsed.map(({ listId, title, url, publishedAt, books }) => [listId, title, url, publishedAt, books.length])).toEqual([
      [
        'hardcover-list:3',
        'Hardcover list: NPR Top 100 Science Fiction & Fantasy',
        'https://hardcover.app/@adam/lists/npr-top-100-science-fiction-fantasy',
        '2026-11-30T08:15:00.000Z',
        11,
      ],
      ['hardcover-list:120', 'Hardcover list: Cozy reads', 'https://hardcover.app/@reader_1/lists/cozy-reads', null, 10],
    ]);
    expect(parsed[0]).toMatchObject({ source: 'hardcover', lane: null, year: null });
  });

  it.each([
    ['no lists', { data: { lists: [] } }],
    ['lists with no readable books', { data: { lists: [{ id: 1, name: 'A', slug: 'a', user: { username: 'u' }, list_books: [] }] } }],
    ['an error body', { errors: [{ message: 'denied' }] }],
  ])('reads nothing from %s', (_name, body) => {
    expect(parseHardcoverLists(body)).toBeNull();
  });
});
