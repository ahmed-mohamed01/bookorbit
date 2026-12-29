import { describe, expect, it } from 'vitest';

import { FEEL_VERSION, type FeelAxis, type FeelProfile } from '../pipeline/feel';
import type { AnsweredMood } from '../pipeline/reader-answers';
import { describe as describeBook, likeness, likenessScale, saidOf, type BookPoint, type LikenessScale } from './book-match';
import type { BookVectors } from './book-vectors.service';
import { usualAnswers, type BookCommonness } from './phrase-commonness';
import { record } from './testing';
import { unit } from './vector-math';

const vector = (...values: number[]) => unit(Float32Array.from(values))!;
const zero = () => new Float32Array(3);
const commonness = (appeal: number[], usual = zero()): BookCommonness => ({
  ready: true,
  usual: { appeal: usual, putOffs: zero(), about: zero(), answers: Array(19).fill(0.4) },
  appeal,
  putOffs: [],
});
const vectors = (...appeal: Float32Array[]): BookVectors => ({ appeal, putOffs: [], about: vector(0, 0, 1) });
const profile = (values: Partial<Record<FeelAxis, [number, number]>>): FeelProfile => ({
  version: FEEL_VERSION,
  axes: Object.fromEntries(Object.entries(values).map(([axis, [value, confidence]]) => [axis, { value, confidence }])),
  themes: ['heist'],
});
const point = (change: Partial<BookPoint>): BookPoint => ({
  readers: vector(1, 0, 0),
  about: vector(1, 0, 0),
  axes: {},
  themes: [],
  known: 'well',
  ...change,
});
const plain: LikenessScale = { readers: { mean: 0, deviation: 1 }, feel: { mean: 0, deviation: 1 }, about: { mean: 0, deviation: 1 } };

describe('book match', () => {
  it('measures nonfiction by subject and leaves the fiction weights in place', () => {
    const nonfiction = point({ kind: 'nonfiction' });
    const differentSubject = point({ kind: 'nonfiction', about: vector(0, 1, 0) });
    const sameSubject = point({ kind: 'nonfiction', about: nonfiction.about });
    const scale = { ...plain, moods: { mean: -10, deviation: 1 } };
    expect(likeness(nonfiction, differentSubject, scale).total).toBeCloseTo(0.35 / 0.85);
    expect(likeness(nonfiction, sameSubject, scale).total).toBeCloseTo(1);
    expect(likeness({ ...nonfiction, kind: 'fiction' }, differentSubject, scale).total).toBeCloseTo(0.45 / 0.75);
  });

  it('adds up the phrases by spread, rarity and what this reader cares about', () => {
    const book = record(['a', 'b']);
    book.appeal[1].spread = 'few';
    const own = vectors(vector(1, 0, 0), vector(0, 1, 0));
    expect([...describeBook(book, null, own, commonness([1, 1])).readers!]).toEqual([...vector(1, 0.5, 0)]);
    expect([...describeBook(book, null, own, commonness([0.5, 1])).readers!]).toEqual([...vector(0.5, 0.5, 0)]);
    expect([...describeBook(book, null, own, commonness([1, 1]), [1, 1.5]).readers!]).toEqual([...vector(1, 0.75, 0)]);
  });

  it('takes away what every book is praised for', () => {
    const usual = Float32Array.from([0.6, 0, 0]);
    const { readers } = describeBook(record(['a']), null, vectors(vector(0.6, 0.8, 0)), commonness([1], usual));
    expect(readers![0]).toBeCloseTo(0, 5);
    expect(readers![1]).toBeCloseTo(1, 5);
  });

  it('knows no readers for a book without reviews, or with only phrases every book gets, and gives it no total', () => {
    const blurb = describeBook(record([], [], { known: 'blurb' }), profile({ tone: [1, 1] }), vectors(), commonness([]));
    expect(blurb).toMatchObject({ readers: null, themes: ['heist'], known: 'blurb', axes: { tone: { value: 1 } } });
    expect(describeBook(record(['a']), null, vectors(vector(1, 0, 0)), commonness([0])).readers).toBeNull();
    expect(likeness(blurb, point({}), plain)).toMatchObject({ readers: null, total: null });
    expect(likeness(blurb, point({ about: vector(0, 0, 1) }), plain).about).toBeCloseTo(1, 5);
  });

  it('compares feel by the mean gap, weighted by the less sure of the two', () => {
    const a = profile({ tone: [1, 1], pace: [0.5, 1], humour: [0.5, 1], stakes: [0.5, 1] });
    const b = profile({ tone: [0, 0.5], pace: [0.5, 0.5], humour: [0.5, 1], stakes: [0.5, 1], wonder: [1, 1] });
    expect(likeness(point({ axes: a.axes }), point({ axes: b.axes }), plain).feel).toBeCloseTo(1 - 0.5 / 3, 5);
    const { stakes, ...three } = b.axes;
    expect(stakes).toBeDefined();
    expect(likeness(point({ axes: a.axes }), point({ axes: three }), plain).feel).toBeNull();
  });

  it('weighs standard scores, and a missing part leaves its weight to the others', () => {
    const scale: LikenessScale = { readers: { mean: 0.5, deviation: 0.25 }, feel: { mean: 0.5, deviation: 0.5 }, about: { mean: 1, deviation: 0.5 } };
    const { axes } = profile({ tone: [1, 1], pace: [1, 1], humour: [1, 1], stakes: [1, 1] });
    expect(likeness(point({ axes }), point({ axes }), scale).total).toBeCloseTo(0.45 * 2 + 0.25 * 1 + 0.3 * 0, 5);
    expect(likeness(point({}), point({}), scale).total).toBeCloseTo((0.45 * 2) / 0.75, 5);
    expect(likeness(point({ about: null }), point({}), scale).total).toBeCloseTo(2, 5);
    expect(likeness(point({ axes }), point({ axes }), scale)).toMatchObject({
      moodless: expect.closeTo((0.45 * 2) / 0.75, 5),
      subject: expect.closeTo(0, 5),
    });
    expect(likeness(point({ about: null }), point({}), scale)).toMatchObject({ moodless: expect.closeTo(2, 5), subject: null });
    expect(likeness(point({ readers: null }), point({}), scale)).toMatchObject({ total: null, moodless: null, subject: expect.closeTo(0, 5) });
  });

  it('measures the usual pair the same way every time, from books whose readers are known', () => {
    const points = Array.from({ length: 40 }, (_, i) => point({ readers: vector(Math.cos(i), Math.sin(i), 0) }));
    const scale = likenessScale(points);
    expect(likenessScale(points)).toEqual(scale);
    expect(scale.readers.mean).toBeCloseTo(0, 1);
    expect(scale.readers.deviation).toBeCloseTo(Math.SQRT1_2, 1);
    expect(scale.about).toEqual({ mean: expect.closeTo(1, 5), deviation: expect.closeTo(0, 5) });
    expect(likenessScale([...points, point({ readers: null, about: vector(0, 1, 0) })]).about.mean).toBeCloseTo(1, 5);
  });

  it('has a usable scale for one book or none', () => {
    expect(likenessScale([])).toEqual({ readers: { mean: 0, deviation: 0 }, feel: { mean: 0, deviation: 0 }, about: { mean: 0, deviation: 0 } });
    expect(likeness(point({}), point({}), likenessScale([point({})])).total).toBe(0);
  });
});

describe('moods in the match', () => {
  const withMoods = { ...plain, moods: { mean: 0, deviation: 0.5 } };
  const book = (moods: Partial<Record<AnsweredMood, number>>, confidence = 0.8) => {
    const sure = Object.fromEntries(Object.entries(moods).map(([name, value]) => [name, { value, confidence }]));
    return describeBook(
      record(['a'], [], { answers: { moods: sure, characters: {}, suits: null } }),
      null,
      vectors(vector(1, 0, 0)),
      commonness([1]),
    );
  };
  const both = book({ dark: 0.9, funny: 0.9, tense: 0.5, sad: 0.4 });

  it('finds a dark and funny book nearer to another one than to a dark one or a funny one', () => {
    const near = (moods: Partial<Record<AnsweredMood, number>>) => likeness(both, book(moods), withMoods).moods!;
    const other = near({ dark: 0.8, funny: 0.8, tense: 0.6, sad: 0.3 });
    expect(other).toBeGreaterThan(0.9);
    expect(other).toBeGreaterThan(near({ dark: 0.9, funny: 0, tense: 0.5, sad: 0.4 }) + 0.3);
    expect(other).toBeGreaterThan(near({ dark: 0, funny: 0.9, tense: 0.5, sad: 0.4 }) + 0.3);
  });

  it('weighs a fifth beside the others in standard scores, and leaves the total without the mood as it was', () => {
    const plainly = likeness(point({}), point({}), withMoods);
    const same = likeness(point({ answers: both.answers }), point({ answers: both.answers }), withMoods);
    expect(same.moods).toBeCloseTo(1, 5);
    expect(same.total).toBeCloseTo((0.45 + 0.3 + 0.2 * 2) / 0.95, 5);
    expect(same.moodless).toBe(plainly.moodless);
    expect(likeness(point({ answers: both.answers }), point({}), withMoods)).toEqual(plainly);
    expect(likeness(point({ answers: both.answers }), point({ answers: both.answers }), plain).total).toBe(plainly.total);
  });

  it('compares four known answers or more, and none that is half sure or less', () => {
    const three = book({ dark: 0.9, funny: 0.9, tense: 0.5 });
    expect(likeness(both, three, withMoods).moods).toBeNull();
    expect(likeness(both, book({ dark: 0.9, funny: 0.9, tense: 0.5, sad: 0.4 }, 0.5), withMoods).moods).toBeNull();
    expect(book({ dark: 0.9 }, 0.51).answers!.filter(Boolean)).toHaveLength(1);
  });

  it('leaves out a question that too few sample books have an answer to, and compares by the rest', () => {
    const sure = (value: number) => ({ value, confidence: 0.8 });
    const answered = (drives?: number) =>
      record(['a'], [], {
        answers: {
          moods: { dark: sure(0.9), funny: sure(0.2), tense: sure(0.7), sad: sure(0.3) },
          characters: drives === undefined ? {} : { drives: sure(drives) },
          suits: null,
        },
      });
    const usualOf = (withDrives: number) =>
      usualAnswers(Array.from({ length: 40 }, (_, i) => ({ record: answered(i < withDrives ? 0.5 : undefined) })));
    const moods = (usual: (number | null)[]) => {
      const lower = usual.map((mean) => (mean === null ? null : mean - 0.1));
      const [a, b] = [0.9, 0.1].map((value) => ({ ...point({}), ...saidOf(answered(value), null, { answers: lower }) }));
      return likeness(a, b, withMoods).moods!;
    };
    expect(usualOf(19).at(-2)).toBeNull();
    expect(usualOf(20).at(-2)).toBeCloseTo(0.5, 8);
    expect(moods(usualOf(19))).toBeCloseTo(1, 5);
    expect(moods(usualOf(20))).toBeLessThan(0.9);
  });

  it('counts each answer by how sure both books are of it', () => {
    const at = (value: number, weight: number) => ({ value, weight });
    const a = point({ answers: [at(1, 0.4), at(1, 0.4), at(1, 0.4), at(1, 0.2)] });
    const b = point({ answers: [at(1, 0.4), at(1, 0.4), at(1, 0.4), at(-1, 0.1)] });
    expect(likeness(a, b, withMoods).moods).toBeCloseTo((0.48 - 0.02) / (0.48 + 0.02), 5);
  });

  it('has a usual likeness only once enough pairs have answers', () => {
    const answered = Array.from({ length: 40 }, (_, i) => book({ dark: i / 40, funny: ((i * 7) % 40) / 40, tense: ((i * 11) % 40) / 40, sad: 0.9 }));
    const usual = likenessScale(answered).moods!;
    expect(usual.deviation).toBeGreaterThan(0);
    expect(likenessScale([...answered.slice(0, 3), ...Array.from({ length: 60 }, () => point({}))])).not.toHaveProperty('moods');
  });
});
