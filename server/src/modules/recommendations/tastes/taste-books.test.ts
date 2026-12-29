import { describe, expect, it } from 'vitest';

import type { LikedWork } from '../pipeline/liked-work';
import type { ReadingRow } from '../pipeline/seed-selection';
import { selectPool, type PoolMember } from '../pipeline/taste-pool';
import { sameWork, workKey } from '../pipeline/work-identity';
import { amongWorks, sameSeries, tasteBooks, tasteLikes } from './taste-books';
import { readingRow } from './testing';

const NOW = new Date('2026-12-28T12:00:00Z');
const volume = (title: string, seriesIndex: string | null, change: Partial<ReadingRow> = {}) =>
  readingRow(title, { seriesName: 'The Saga of Ash', seriesIndex, ...change });
const member = (title: string, change: Partial<PoolMember> = {}): PoolMember => ({
  title,
  authors: ['A Writer'],
  seriesName: null,
  audibleId: null,
  verdict: 0.5,
  weight: 1,
  ...change,
});

const like = (title: string, seriesName: string | null = null): LikedWork => ({
  title,
  authors: ['A Writer'],
  workKey: title,
  seriesName,
  audibleId: null,
  createdAt: NOW,
});

describe('taste likes', () => {
  it('drops a like only when the reader has a verdict on the book', () => {
    const rows = [
      readingRow('Rated', { rating: 2 }),
      readingRow('Finished', { finishedAt: NOW }),
      readingRow('Abandoned', { status: 'abandoned' }),
      readingRow('Unread', { status: 'unread' }),
      readingRow('Reading', { status: 'reading' }),
    ];
    const likes = ['Rated', 'Finished', 'Abandoned', 'Unread', 'Reading', 'Not owned'].map((title) => like(title));
    expect(tasteLikes(likes, rows).map(({ title }) => title)).toEqual(['Unread', 'Reading', 'Not owned']);
  });

  it('beats the weak verdict of a book being read, as one book', () => {
    const rows = [volume('Ash One', '1', { status: 'reading', progress: 60, lastSessionAt: NOW, audibleId: 'B000000001' })];
    const options = { includeReading: true, readerSignals: true };
    const verdicts = (likes: LikedWork[]) =>
      tasteBooks(selectPool(rows, likes, NOW, [], options), rows).map(({ title, verdict }) => [title, verdict]);
    expect(verdicts([])).toEqual([['Ash One', 0.3]]);
    expect(verdicts(tasteLikes([like('Ash One')], rows))).toEqual([['Ash One', 0.8]]);
  });
});

describe('taste books', () => {
  it('holds the mean rating of a book or its volumes out of ten, Enjoyment before stars, and none for a finish or a like', () => {
    const rows = [
      volume('Ash One', '1', { rating: 5 }),
      volume('Ash Two', '2', { rating: 5, enjoyment: 8 }),
      volume('Ash Three', '3'),
      readingRow('Half', { rating: 4.5 }),
      readingRow('Finished', { finishedAt: NOW }),
    ];
    const books = tasteBooks(selectPool(rows, [like('Liked')], NOW), rows);
    expect(Object.fromEntries(books.map(({ title, rating }) => [title, rating]))).toEqual({ 'Ash One': 9, Half: 9, Finished: null, Liked: null });
  });

  it('judges a series by the first volume the reader opened, not the newest or a prequel', () => {
    const rows = [
      volume('Ash Prequel', '0.5'),
      volume('Ash Two', '2', { rating: 5, ratedAt: NOW }),
      volume('Ash Three', '3', { rating: 4, ratedAt: NOW }),
      volume('Ash One', '1', { status: 'unread' }),
    ];
    const pool = selectPool(rows, [], NOW, [], { includeReading: true, readerSignals: true });
    const [book, ...rest] = tasteBooks(pool, rows);
    expect(rest).toEqual([]);
    expect(book).toMatchObject({
      title: 'Ash Two',
      key: workKey(rows[1]),
      volumes: 3,
      verdict: pool[0].verdict,
      weight: pool[0].weight,
      row: rows[1],
    });
  });

  it('keeps the pool book for a series with no numbered volume, and for a book alone', () => {
    const rows = [volume('Ash Side Story', null, { rating: 5 }), readingRow('Alone', { rating: 4, seriesIndex: '1' })];
    const books = tasteBooks(
      [member('Ash Side Story', { seriesName: 'The Saga of Ash', verdict: 1 }), member('Alone'), member('Liked on Discover')],
      rows,
    );
    expect(books.map(({ title, row, volumes, top }) => [title, row?.title ?? null, volumes, top])).toEqual([
      ['Ash Side Story', 'Ash Side Story', 1, true],
      ['Alone', 'Alone', 1, false],
      ['Liked on Discover', null, 0, false],
    ]);
  });

  it('makes one of a series spelled two ways, with the strongest verdict and every volume', () => {
    const rows = [
      readingRow('The Eye of the World', { seriesName: 'The Wheel of Time Series', seriesIndex: '1', authors: ['Robert Jordan'] }),
      readingRow('A Memory of Light', { seriesName: 'Wheel of Time', seriesIndex: '14', authors: ['Brandon Sanderson', 'Robert Jordan'] }),
    ];
    const books = tasteBooks(
      [
        member('The Eye of the World', { seriesName: 'The Wheel of Time Series', authors: ['Robert Jordan'], verdict: 0.4 }),
        member('A Memory of Light', { seriesName: 'Wheel of Time', authors: ['Brandon Sanderson', 'Robert Jordan'], verdict: 1, weight: 0.9 }),
      ],
      rows,
    );
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ title: 'The Eye of the World', verdict: 1, weight: 0.9, volumes: 2, top: true });
  });

  it('keeps apart Mistborn’s two eras, which share an author, and a series liked and disliked', () => {
    const author = { authors: ['Brandon Sanderson'] };
    const eras = [
      member('The Final Empire', { ...author, seriesName: 'Mistborn' }),
      member('The Alloy of Law', { ...author, seriesName: 'Wax and Wayne' }),
      member('Shadows of Self', { ...author, seriesName: 'Mistborn: Wax and Wayne' }),
    ];
    expect(tasteBooks(eras, []).map(({ title }) => title)).toEqual(['The Final Empire', 'The Alloy of Law']);
    expect(tasteBooks([member('One', { seriesName: 'Ash' }), member('Two', { seriesName: 'Ash', verdict: -0.8 })], [])).toHaveLength(2);
  });

  it('needs a shared surname and whole words to call two names one series', () => {
    const ref = (seriesName: string | null, ...authors: string[]) => ({ seriesName, authors });
    expect(sameSeries(ref("The Hitchhiker's Guide", 'Douglas Adams'), ref("Hitchhiker's Guide to the Galaxy", 'Eoin Colfer', 'Douglas Adams'))).toBe(
      true,
    );
    expect(sameSeries(ref('Legacy', 'A Writer'), ref('Legacy', 'B Other'))).toBe(false);
    expect(sameSeries(ref('Foundation', 'A Writer'), ref('Foundations of Steel', 'A Writer'))).toBe(false);
    expect(sameSeries(ref(null, 'A Writer'), ref(null, 'A Writer'))).toBe(false);
  });

  it('gives a book held under two series once', () => {
    const books = tasteBooks([member('Elantris', { seriesName: 'Elantris' }), member('Elantris', { seriesName: 'The Cosmere' })], []);
    expect(books).toHaveLength(1);
  });
});

describe('amongWorks', () => {
  it('answers as comparing with every work does, on random books', () => {
    let state = 20_261_229;
    const pick = <T>(values: readonly T[]) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return values[(state >>> 16) % values.length];
    };
    const titles = ['Ash', 'The Ash', 'Ash: A Novel', 'Ember', 'Ember (Book 2)', 'Ember (Book 3)', 'Salt - Special Edition', 'Salt', '???', ''];
    const authors = ['A Writer', 'a. writer', 'Ann Writer', 'B Other', 'Bo Other', 'Writer', '', '!!'];
    const series = [null, '', 'Legacy', 'The Saga of Ash', 'Saga of Ash', 'Foundation', 'Foundations of Steel', 'The Foundations of Steel Trilogy'];
    const work = () => ({ title: pick(titles), authors: [pick(authors), pick(authors)].slice(0, pick([0, 1, 2])), seriesName: pick(series) });
    let found = 0;
    for (let round = 0; round < 300; round++) {
      const works = Array.from({ length: pick([0, 1, 3, 8]) }, work);
      const among = amongWorks(works);
      for (let asked = 0; asked < 10; asked++) {
        const book = work();
        const expected = works.some((other) => sameWork(book, other) || sameSeries(book, other));
        expect(among(book), JSON.stringify({ book, works })).toBe(expected);
        if (expected) found++;
      }
    }
    expect(found).toBeGreaterThan(200);
  });
});
