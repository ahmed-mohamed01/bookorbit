import { describe, expect, it } from 'vitest';

import type { ReadingRow } from '../pipeline/seed-selection';
import { selectPool } from '../pipeline/taste-pool';
import { tasteBooks } from './taste-books';
import { importTastes, readTasteFile } from './taste-import';
import { readingRow } from './testing';

const NOW = new Date('2026-12-28T12:00:00Z');
const liked = (title: string, change: Partial<ReadingRow> = {}) => readingRow(title, { rating: 5, ratedAt: NOW, finishedAt: NOW, ...change });
const load = (rows: ReadingRow[], tastes: object[], alone: unknown[] = []) =>
  importTastes(readTasteFile({ tastes, alone }), tasteBooks(selectPool(rows, [], NOW), rows), rows);
const titles = (works: { title: string }[]) => works.map(({ title }) => title);

describe('importTastes', () => {
  it('saves the groups strongest first, named and shown, with the keys of this library', () => {
    const { stored } = load(
      [liked('Ash'), liked('Tide'), liked('Fen'), liked('Lone')],
      [
        { name: 'Weak', shares: 'Rain.', strength: 1, core: ['Fen'], also: ['Ash', 'Fen'] },
        { name: 'Strong', strength: 3, core: ['Ash', 'Tide'] },
      ],
      ['Lone', 'Ash'],
    );
    expect(stored.tastes.map(({ name }) => name)).toEqual(['Strong', 'Weak']);
    const [strong, weak] = stored.tastes;
    expect(strong).toMatchObject({ hidden: false, namedFor: strong.core.map(({ key }) => key) });
    expect(titles(weak.also)).toEqual(['Ash']);
    expect(titles(stored.alone)).toEqual(['Lone']);
    expect(new Set(stored.judged)).toEqual(new Set([...strong.core, ...weak.core].map(({ key }) => key)));
  });

  it('finds a book without its subtitle or volume, and a series by any of its volumes', () => {
    const series = { seriesName: 'Glass Harbour' };
    const rows = [
      liked('Slow Rain, Vol. 6'),
      liked('Ember: A Novel'),
      liked('First Light', { ...series, seriesIndex: '1' }),
      liked('Second Light', { ...series, seriesIndex: '2' }),
    ];
    const { stored, notFound } = load(rows, [{ name: 'All', core: ['Slow Rain', 'Ember', 'Second Light'] }]);
    expect(notFound).toEqual([]);
    expect(titles(stored.tastes[0].core)).toEqual(['Slow Rain, Vol. 6', 'Ember: A Novel', 'First Light']);
  });

  it('tells two books of one title apart by author, and leaves them out when no author is given', () => {
    const rows = [liked('Echo', { authors: ['Ann Bee'] }), liked('Echo', { authors: ['Cy Dee'], bookId: 2 }), liked('Ash')];
    const unnamed = load(rows, [{ name: 'A', core: ['Echo', 'Ash'] }]);
    expect(unnamed.ambiguous).toEqual(['Echo']);
    expect(titles(unnamed.stored.tastes[0].core)).toEqual(['Ash']);
    const named = load(rows, [{ name: 'A', core: [{ title: 'Echo', author: 'Cy Dee' }] }]);
    expect(named.stored.tastes[0].core[0].authors).toEqual(['Cy Dee']);
  });

  it('puts a book at the core of one group, and reports books and groups it could not find', () => {
    const rows = [liked('Ash'), readingRow('Dull', { rating: 1, ratedAt: NOW })];
    const { stored, notFound, empty } = load(rows, [
      { name: 'First', core: ['Ash'] },
      { name: 'Second', core: ['Ash', 'Dull', 'Never'] },
    ]);
    expect(stored.tastes).toHaveLength(1);
    expect(notFound).toEqual(['Dull', 'Never']);
    expect(empty).toEqual(['Second']);
  });
});

describe('readTasteFile', () => {
  it.each([
    [[], 'The file must be an object'],
    [{ tastes: [] }, 'tastes is empty'],
    [{ tastes: [{ name: '', core: [] }] }, 'tastes[0].name must be text'],
    [{ tastes: [{ name: 'A', core: [{ author: 'B' }] }] }, 'tastes[0].core[0].title must be text'],
  ])('says what is wrong with %j', (value, message) => expect(() => readTasteFile(value)).toThrow(message));
});
