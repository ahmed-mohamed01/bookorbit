import { describe, expect, it } from 'vitest';

import file from './__fixtures__/npr-year.json';
import { parseNprYear } from './npr.parser';

describe('parseNprYear', () => {
  const [speculative, nonfiction] = parseNprYear(file, 2025) ?? [];
  const titles = (list: typeof speculative) => list.books.map(({ title }) => title);

  it('makes one list of speculative fiction and one of nonfiction', () => {
    expect(speculative).toMatchObject({ listId: 'npr:2025:sff', source: 'npr', lane: null, year: 2025, publishedAt: null });
    expect(nonfiction).toMatchObject({ listId: 'npr:2025:nonfiction', title: 'NPR Books We Love 2025: Nonfiction', lane: 'nonfiction' });
    expect(titles(nonfiction)).toContain('Abundance');
    expect(titles(speculative)).not.toContain('Abundance');
  });

  it("leaves out cookbooks, children's books and comics, but not a novel about food", () => {
    expect(titles(speculative)).toContain('Automatic Noodle');
    for (const title of ['Oasis', 'Simplicity', 'Scarlet Morning']) expect(titles(speculative)).not.toContain(title);
    for (const title of ['Recipes from the American South', 'The History of We', 'Breadcrumbs: Coming of Age in Post-Soviet Poland']) {
      expect(titles(nonfiction)).not.toContain(title);
    }
  });

  it('reads the cover as an ISBN only where it is one', () => {
    const isbn = (title: string) => [...speculative.books, ...nonfiction.books].find((book) => book.title.startsWith(title))?.isbn13;
    expect(isbn('Baldwin')).toBe('9780374178710');
    expect(isbn('The Last Tiger')).toBe('9798217002047');
    expect(isbn('The Voice of Blood')).toBeUndefined();
    expect(isbn('The MASH Up')).toBeUndefined();
  });

  it("takes NPR's own cover for every book, named as NPR names it", () => {
    const cover = (title: string) => [...speculative.books, ...nonfiction.books].find((book) => book.title.startsWith(title))?.coverUrl;
    expect(cover('Baldwin')).toBe('https://apps.npr.org/best-books/assets/synced/covers/2025/0374178712.jpg');
    expect(cover('The Voice of Blood')).toMatch(/^https:\/\/apps\.npr\.org\/best-books\/assets\/synced\/covers\/2025\/[0-9A-Za-z-]+\.jpg$/);
  });

  it('builds no cover address from a cover name with other characters', () => {
    const odd = file.map((entry, index) => (index === 0 ? { ...entry, cover: '../secret?x=1' } : entry));
    const books = (parseNprYear(odd, 2025) ?? []).flatMap((list) => list.books);
    expect(books.every(({ coverUrl }) => !coverUrl || !coverUrl.includes('..'))).toBe(true);
  });

  it('splits several authors', () => {
    expect(nonfiction.books.find(({ title }) => title === 'Abundance')?.authors).toEqual(['Ezra Klein', 'Derek Thompson']);
  });

  it.each([[{}], [null], [[]], [[{ title: 'No tags', author: 'A. Writer' }]], [file.map((entry) => ({ ...entry, tags: ['renamed'] }))]])(
    'reads nothing from an unrecognised file',
    (value) => {
      expect(parseNprYear(value, 2025)).toBeNull();
    },
  );
});
