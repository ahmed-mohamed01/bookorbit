import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseBookListsPage, parseReaderListPage, readerListUrl } from './goodreads-pages.parser';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');

describe('Goodreads reader lists', () => {
  it.each(['goodreads-list-show.html', 'goodreads-list-book.html'])('keeps forms and authenticity tokens out of %s', (name) => {
    expect(fixture(name)).not.toMatch(/<\/?form\b|authenticity_token/i);
  });

  it('reads the lists that hold a book, with their size and voters', () => {
    const lists = parseBookListsPage(fixture('goodreads-list-book.html'));
    expect(lists[0]).toEqual({
      id: '4893',
      path: '/list/show/4893.Best_Science_Fiction_of_the_21st_Century',
      title: 'Best Science Fiction of the 21st Century',
      books: 1240,
      voters: 9199,
    });
    expect(lists.find(({ id }) => id === '1')).toMatchObject({ title: 'Best Books Ever', books: 80532 });
    expect(lists.find(({ id }) => id === '72370')).toMatchObject({ title: '/r/PrintSF Recommends Science Fiction Novels', books: 364 });
    expect(new Set(lists.map(({ id }) => id)).size).toBe(lists.length);
    expect(readerListUrl(lists[0])).toBe('https://www.goodreads.com/list/show/4893.Best_Science_Fiction_of_the_21st_Century');
  });

  it('reads the books on a list page', () => {
    const books = parseReaderListPage(fixture('goodreads-list-show.html'));
    expect(books.length).toBe(6);
    expect(books[0]).toMatchObject({ title: 'The Martian', authors: ['Andy Weir'] });
  });

  it('reads nothing from another page', () => {
    expect(parseBookListsPage('<html><body>no lists</body></html>')).toEqual([]);
    expect(parseReaderListPage('<html><body></body></html>')).toEqual([]);
  });
});
