import { describe, expect, it } from 'vitest';

import { indexLists, listRows, listTitle, rawItem } from './list-ranking';
import type { StoredList } from './list-store.repository';

const book = { title: 'Systems of the World', authors: ['Anna Smith'], seriesName: null, seriesIndex: null };

function list(listId: string, settings: Partial<StoredList> = {}): StoredList {
  return {
    listId,
    source: 'npr',
    title: listId,
    lane: 'nonfiction',
    url: 'https://apps.npr.org/best-books/',
    year: 2025,
    publishedAt: null,
    refreshedAt: new Date('2026-12-13'),
    books: [book],
    details: [],
    ...settings,
  };
}

describe('curated lists', () => {
  it("shows a book from the list's own details when its saved listing is a stand-in", () => {
    const detail = { ...rawItem(list('npr:2013:sff', { details: [null] }), book, 0), year: 2200 };
    const catalog = { ...listTitle(detail), coverUrl: null };
    const shown = rawItem(list('npr:2013:sff', { details: [{ ...detail, catalog }] }), book, 0);
    expect(shown).toMatchObject({ title: book.title, year: null });
    expect(shown).not.toHaveProperty('catalog');
  });

  it("shows a list's own cover on a book not yet looked up", () => {
    const cover = 'https://apps.npr.org/best-books/assets/synced/covers/2013/0545397367.jpg';
    const covered = list('npr:2013:sff', { books: [{ ...book, coverUrl: cover }], details: [null] });
    expect(rawItem(covered, covered.books[0], 0)).toMatchObject({ title: book.title, coverUrl: cover });
    expect(rawItem(list('npr:2013:sff', { details: [null] }), book, 0).coverUrl).toBeNull();
  });

  it('indexes shelf membership without making a shelf a row or adding shelf-only candidates', () => {
    const shelf = list('goodreads-shelf:litrpg', { source: 'goodreads_shelf', lane: 'litrpg' });
    const { candidates, mentions } = indexLists([shelf]);
    expect(candidates).toEqual([]);
    expect(mentions(book)).toMatchObject([{ lane: 'litrpg', weight: 0.5 }]);
    expect(listRows([shelf], rawItem)).toEqual([]);
  });

  it('merges Choice categories in the newest year and labels Guardian by its newest date', () => {
    const newerGuardian = list('guardian:books/roundup', { source: 'guardian', year: null, publishedAt: '2026-12-01T00:00:00Z' });
    const olderGuardian = list('guardian:books/archive', { source: 'guardian', year: 2025, publishedAt: '2025-11-01T00:00:00Z' });
    const newerBook = { ...book, title: 'One Sky' };
    const rows = listRows(
      [
        list('goodreads-choice:2025:fantasy', { source: 'goodreads_choice' }),
        list('goodreads-choice:2025:science_fiction', { source: 'goodreads_choice', books: [book, newerBook] }),
        list('goodreads-choice:2024:fantasy', { year: 2024, books: [{ ...book, title: 'Older' }] }),
        list('npr:2025:sff'),
        newerGuardian,
        olderGuardian,
      ],
      rawItem,
    );
    expect(rows.find(({ id }) => id === 'list:choice-sff')).toMatchObject({
      id: 'list:choice-sff',
      sources: ['goodreads_choice'],
      title: 'Goodreads Choice 2025: Fantasy & sci-fi',
      items: [book, newerBook],
    });
    expect(rows.find(({ id }) => id === 'list:guardian')).toMatchObject({
      id: 'list:guardian',
      sources: ['guardian'],
      title: 'Guardian: best recent SFF, December',
    });
    expect(rows.find(({ id }) => id === 'list:npr-sff')?.sources).toEqual(['npr']);
  });

  it('gives Hardcover trending a row of its own, while its popular lists only count as mentions', () => {
    const trending = list('hardcover:trending', { source: 'hardcover', year: null, title: 'Hardcover: trending this month' });
    const popular = list('hardcover-list:3', { source: 'hardcover', year: null, books: [{ ...book, title: 'Listed' }] });
    const rows = listRows([trending, popular], rawItem);
    expect(rows.map(({ id, title, sources }) => [id, title, sources])).toEqual([
      ['list:hardcover-trending', 'Hardcover: trending this month', ['hardcover']],
    ]);
    expect(indexLists([popular]).mentions({ ...book, title: 'Listed' })).toMatchObject([{ list: 'hardcover-list:3', weight: 0.5 }]);
  });
});
