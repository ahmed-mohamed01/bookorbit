import { describe, expect, it } from 'vitest';

import type { LikenessScale } from './book-match';
import { FIT_FLOOR, FIT_FLOOR_ALONE, FIT_MARGIN } from './taste-constants';
import { against, nearestDisliked, fitTo, passes, passMark, pullOf, type FitBook } from './taste-fit';
import type { Shelf } from './taste-shelves';
import { unit } from './vector-math';

// With no feel or about, the total is the readers' cosine times two.
const scale: LikenessScale = { readers: { mean: 0, deviation: 0.5 }, feel: { mean: 0, deviation: 1 }, about: { mean: 0, deviation: 1 } };
const at = (degrees: number, change: Partial<FitBook> = {}, known: 'well' | 'blurb' = 'well'): FitBook => ({
  key: `book ${degrees}`,
  seriesName: null,
  authors: ['A Writer'],
  point: {
    readers: unit(Float32Array.from([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)])),
    about: null,
    axes: {},
    themes: [],
    known,
  },
  shelves: null,
  ...change,
});

describe('fit to a taste', () => {
  it('is the mean likeness to the five nearest books, never to the book itself or its series', () => {
    const taste = [0, 0, 0, 0, 0, 180].map((degrees, i) => at(degrees, { key: String(i) }));
    expect(fitTo(taste, at(60), scale)).toBeCloseTo(1, 5);
    expect(fitTo([at(0), at(60)], at(0), scale)).toBeCloseTo(1, 5);
    const series = { seriesName: 'Ash' };
    expect(fitTo([at(0, series), at(60)], at(1, series), scale)).toBeCloseTo(2 * Math.cos((59 * Math.PI) / 180), 5);
    expect(fitTo([at(0, series)], at(1, series), scale)).toBeNull();
  });

  it('sets nonfiction marks from the same subject likeness used for a candidate', () => {
    const nonfiction = (key: string, subject: number[]) => {
      const book = at(0, { key });
      return { ...book, point: { ...book.point, kind: 'nonfiction' as const, about: Float32Array.from(subject) } };
    };
    const taste = [nonfiction('first', [1, 0]), nonfiction('second', [1, 0])];
    expect(passMark(taste, scale)).toBeCloseTo((2 * 0.35 + 0.5) / 0.85 + FIT_MARGIN);
    expect(fitTo(taste, nonfiction('third', [0, 1]), scale)).toBeCloseTo((2 * 0.35) / 0.85);
    expect(passes(taste, nonfiction('third', [0, 1]), scale)).toBe(false);
  });

  it('never passes a book known only from its blurb or without phrases', () => {
    const taste = [at(0), at(40)];
    const silent = at(20);
    silent.point.readers = null;
    expect(passes(taste, at(20), scale)).toBe(true);
    for (const book of [at(20, {}, 'blurb'), silent]) {
      expect(fitTo(taste, book, scale)).toBeNull();
      expect(passes(taste, book, scale)).toBe(false);
    }
  });

  it('never fits a nonfiction book to a fiction taste', () => {
    const of = (degrees: number, kind?: 'fiction' | 'nonfiction') => {
      const book = at(degrees);
      return { ...book, point: { ...book.point, kind } };
    };
    const taste = [of(0, 'fiction'), of(40)];
    expect(fitTo(taste, of(20, 'nonfiction'), scale)).toBeNull();
    expect(passes(taste, of(20, 'fiction'), scale)).toBe(true);
    expect(passes(taste, of(20), scale)).toBe(true);
    const mixed = [of(0, 'fiction'), of(10, 'fiction'), of(20, 'nonfiction')];
    expect(passes(mixed, of(5, 'fiction'), scale)).toBe(true);
    expect(fitTo(mixed, of(5, 'fiction'), scale)).toBe(fitTo(mixed.slice(0, 2), of(5, 'fiction'), scale));
    expect(fitTo(mixed, of(20, 'nonfiction'), scale)).toBeNull();
  });

  it('lowers the fit of a book of unknown shelf where the taste needs one, and keeps another shelf out', () => {
    const on = (degrees: number, ...shelves: Shelf[]) => at(degrees, { shelves: new Set(shelves) });
    const taste = [on(0, 'speculative'), on(10, 'speculative'), on(20, 'speculative'), on(50)];
    const shelved = fitTo(taste, on(12, 'speculative'), scale)!;
    for (const untold of [on(12), at(12)]) expect(fitTo(taste, untold, scale)).toBeCloseTo(shelved + FIT_MARGIN, 8);
    for (const other of ['thriller', 'nonfiction'] as const) expect(fitTo(taste, on(12, other), scale)).toBeNull();
    const open = [at(0), at(10), at(20), at(50)];
    for (const untold of [on(12), at(12)]) expect(fitTo(open, untold, scale)).toBeCloseTo(shelved, 8);
    expect(passMark(taste, scale)).toBe(passMark(open, scale));
    expect(fitTo([on(0, 'thriller')], on(10, 'speculative'), scale)).toBeNull();
  });

  it('gives a book of unknown shelf no more pull from a loved book for its lowered fit', () => {
    const on = (degrees: number, change: Partial<FitBook> = {}) => at(degrees, { shelves: new Set<Shelf>(['speculative']), ...change });
    const taste = [on(1, { rating: 10 }), on(60)];
    const pull = (book: FitBook) => pullOf(taste, book, fitTo(taste, book, scale)!, scale);
    expect(pull(at(0))).toBeCloseTo(pull(on(0)), 8);
  });

  it('asks for somewhat less than most of the taste’s own books reach, and more of a taste of one', () => {
    expect(passMark([at(0), at(1), at(2)], scale)).toBeGreaterThan(1.9 + FIT_MARGIN);
    expect(passMark([at(0), at(90), at(180)], scale)).toBe(FIT_FLOOR + FIT_MARGIN);
    expect(passMark([at(0)], scale)).toBe(FIT_FLOOR_ALONE + FIT_MARGIN);
    expect(passMark([], scale)).toBe(FIT_FLOOR_ALONE + FIT_MARGIN);
    expect(passes([at(0)], at(60), scale)).toBe(true);
    expect(passes([at(0)], at(80), scale)).toBe(false);
  });

  it('is pulled by a loved book only as far as it is nearer to it than to the taste, and never by itself or its series', () => {
    const series = { seriesName: 'Ash' };
    const pull = (taste: FitBook[], book = at(0)) => pullOf(taste, book, fitTo(taste, book, scale)!, scale);
    const with10 = (degrees: number, change: Partial<FitBook> = {}) => at(degrees, { rating: 10, ...change });
    // Likeness 2 to the loved one and 1 to the other, so a fit of 1.5.
    expect(pull([with10(1), at(60)])).toBeCloseTo(0.3 * 0.5, 2);
    expect(pull([at(1, { rating: 9 }), at(60)])).toBeCloseTo(0.2 * 0.5, 2);
    expect(pull([at(1, { rating: 8 }), at(60)])).toBeCloseTo(0.1 * 0.5, 2);
    for (const rating of [null, 1, 7, 7.9]) expect(pull([at(1, { rating }), at(60)])).toBe(0);
    expect(pull([at(1), with10(60)])).toBe(0);
    expect(pull([with10(0), at(60)])).toBe(0);
    expect(pull([with10(1, series), at(60)], at(0, series))).toBe(0);
  });

  it('counts half of how much more a book is like a disliked one than like the taste, past a gap, with no jump', () => {
    const near = (...disliked: FitBook[]) => nearestDisliked(at(0), disliked, scale);
    expect(near(at(90), at(1))).toBeCloseTo(2, 2);
    expect(near(at(180))).toBe(0);
    expect(near()).toBe(0);
    expect(against(2, 0.4)).toBeCloseTo(0.5, 5);
    expect(against(3, 1.5)).toBeCloseTo(0.5, 5);
    expect(against(2, 1.5)).toBe(0);
    expect(against(1, -1)).toBe(0);
  });
});
