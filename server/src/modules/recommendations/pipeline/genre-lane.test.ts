import { describe, expect, it } from 'vitest';

import { bookLane, commonLane, laneFit, type LaneBook } from './genre-lane';

const SFF = 'Science Fiction & Fantasy';
const book = (overrides: Partial<LaneBook> = {}): LaneBook => ({
  title: 'A Title',
  subtitle: null,
  series: [],
  description: null,
  genres: [],
  ...overrides,
});

describe('bookLane', () => {
  it.each<[string, Partial<LaneBook>]>([
    ['title', { title: 'Azarinth Healer: A LitRPG Adventure' }],
    ['subtitle', { subtitle: 'A Progression Fantasy Epic' }],
    ['series', { series: [{ asin: null, name: 'Lit RPG Tales', index: '1' }] }],
    ['description', { description: 'The System Apocalypse begins.' }],
  ])('finds LitRPG in the %s before any genre', (_field, words) => {
    expect(bookLane(book({ genres: [[SFF, 'Fantasy', 'Paranormal & Urban']], ...words }))).toBe('litrpg');
  });

  it('reads only the first 300 characters of a description, and whole words for LitRPG', () => {
    const genres = [[SFF, 'Fantasy']];
    expect(bookLane(book({ genres, description: `${'x'.repeat(300)} litrpg` }))).toBe('fantasy');
    expect(bookLane(book({ genres, title: 'Splitrpgs' }))).toBe('fantasy');
  });

  it('takes isekai, progression and system words as LitRPG only in speculative fiction', () => {
    const fantasy = [[SFF, 'Fantasy', 'Epic']];
    expect(bookLane(book({ title: 'Bog Standard Isekai: Scarred', genres: fantasy }))).toBe('litrpg');
    expect(bookLane(book({ description: `${'A quiet start. '.repeat(25)}Then the System arrived.`, genres: fantasy }))).toBe('litrpg');
    expect(bookLane(book({ title: 'The System: Who Rigged It', genres: [['Politics & Social Sciences']] }))).toBe('nonfiction');
    expect(bookLane(book({ description: `${'x'.repeat(620)} the system`, genres: fantasy }))).toBe('fantasy');
  });

  it('goes by the second step of the science fiction and fantasy ladder, the larger share first', () => {
    expect(bookLane(book({ genres: [[SFF, 'Science Fiction', 'Space Opera']] }))).toBe('science_fiction');
    expect(bookLane(book({ genres: [[SFF, 'Fantasy'], ['Literature & Fiction']] }))).toBe('fantasy');
    expect(
      bookLane(
        book({
          genres: [
            [SFF, 'Fantasy'],
            [SFF, 'Science Fiction'],
          ],
        }),
      ),
    ).toBe('science_fiction');
    expect(
      bookLane(
        book({
          genres: [
            [SFF, 'Fantasy', 'Epic'],
            [SFF, 'Fantasy', 'Action & Adventure'],
            [SFF, 'Science Fiction', 'Time Travel'],
          ],
        }),
      ),
    ).toBe('fantasy');
    expect(bookLane(book({ genres: [[SFF]] }))).toBe('other');
  });

  it('calls a book nonfiction only for a category it knows and without a fiction one beside it', () => {
    expect(bookLane(book({ genres: [['History', 'World']] }))).toBe('nonfiction');
    expect(bookLane(book({ genres: [['History'], ['Literature & Fiction', 'Historical Fiction']] }))).toBe('other');
    expect(bookLane(book({ genres: [['A New Category']] }))).toBe('other');
  });

  it('has no lane for a book nothing is known about', () => {
    expect(bookLane(book())).toBeNull();
  });
});

describe('commonLane', () => {
  it('takes the lane most books share and the earlier one on a tie', () => {
    expect(commonLane(['fantasy', null, 'litrpg', 'fantasy'])).toBe('fantasy');
    expect(commonLane(['fantasy', 'litrpg'])).toBe('litrpg');
    expect(commonLane([null, null])).toBeNull();
    expect(commonLane([])).toBeNull();
  });
});

describe('laneFit', () => {
  it('sets the best lane to 1, smooths the rest, and gives an unknown one half', () => {
    const { part, weights } = laneFit([
      { lane: 'litrpg', weight: 3 },
      { lane: 'fantasy', weight: 1 },
      { lane: 'science_fiction', weight: -2 },
      { lane: null, weight: 5 },
    ]);
    expect(part('litrpg')).toBe(1);
    expect(part('fantasy')).toBe(0.5);
    expect(part('science_fiction')).toBe(0.25);
    expect(part('nonfiction')).toBe(0.25);
    expect(part(null)).toBe(0.5);
    expect(weights.get('science_fiction')).toBe(0);
  });

  it('treats every known lane alike when nothing is finished', () => {
    const { part } = laneFit([]);
    expect([part('litrpg'), part('other'), part(null)]).toEqual([1, 1, 0.5]);
  });
});
