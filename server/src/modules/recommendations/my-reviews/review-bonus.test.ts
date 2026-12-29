import { expect, it, vi } from 'vitest';

import { workKey } from '../pipeline/work-identity';
import { readingRow, record } from '../tastes/testing';
import { reviewBonus } from './review-bonus';
import { ReviewEvidence } from './review-fit';
import type { MyReviewEvidence } from './my-reviews.service';

const model = { connectionId: 1, model: 'fixture' };
const high = { value: 0.9, confidence: 0.9 };
const near = Float32Array.of(0.8, 0.6);
const confirmed = Float32Array.of(1, 0);
const rows = [
  readingRow('Glass Lantern', { bookId: 1, authors: ['Fia Mottle'], seriesName: 'Storm Kilns', rating: 5 }),
  readingRow('Copper Lantern', { bookId: 2, authors: ['Fia Mottle'], seriesName: 'The Storm Kilns Series', rating: 5 }),
  readingRow('Tin Bells', { bookId: 3, authors: ['Fen Brindled'], rating: 5 }),
  readingRow('Reed Clocks', { bookId: 4, authors: ['Dessi Spindle'], rating: 5 }),
  readingRow('Small Lathes', { bookId: 5, authors: ['Jori Bramble'], rating: 5 }),
  readingRow('Tide Works', { bookId: 6, authors: ['Elli Yarrow'], rating: 5 }),
  readingRow('Morning Tools', { bookId: 7, authors: ['Linna Tangle'], rating: 1 }),
];
const review = (row: (typeof rows)[number], extra: Partial<MyReviewEvidence> = {}): MyReviewEvidence => ({
  bookId: row.bookId,
  workKey: workKey(row),
  confirmed: [],
  contradicted: [],
  named: [{ text: 'patient contraptions', letter: null }],
  vectorModel: model,
  namedVectors: [near],
  moods: { funny: high },
  characters: { clever: high },
  ...extra,
});
const story = record(['inventive tools']);
const vectors = { about: confirmed, appeal: [confirmed], putOffs: [] };

it('uses cosine and high known answers, counts a series once, and grows only to six points', async () => {
  const evidence = rows.map((row, i) => review(row, i === 0 ? { confirmed: ['inventive tools'], named: [], namedVectors: null } : {}));
  const feel = { recordsStrict: vi.fn(() => Promise.resolve(new Map([[workKey(rows[0]), story]]))) };
  const shared = { load: vi.fn(() => Promise.resolve(new Map([[workKey(rows[0]), vectors]]))) };
  const bonus = (at: number) => reviewBonus(new ReviewEvidence(evidence.slice(0, at), model), rows, [], feel, shared);
  expect(await bonus(2)).toBeUndefined();
  const two = (await bonus(3))!;
  expect(two.score(story, vectors)).toBe(2);
  expect(two.score(story, { ...vectors, appeal: [Float32Array.of(-1, 0)] })).toBe(0);
  expect(two.score(record([], [], { answers: { moods: {}, characters: { clever: high }, suits: null } }))).toBe(2);
  expect(two.score(record([], [], { answers: { moods: { funny: { ...high, confidence: 0.5 } }, characters: {}, suits: null } }))).toBe(0);
  expect((await bonus(4))!.score(story, vectors)).toBe(4);
  expect((await bonus(7))!.score(story, vectors)).toBe(6);
  expect(feel.recordsStrict).toHaveBeenCalledTimes(4);
  expect(shared.load).toHaveBeenCalledTimes(4);
});

it('requires different authors and ignores mentions from a disliked book', async () => {
  const sameAuthor = { ...rows[1], seriesName: 'Soot Winds' };
  const books = [rows[0], sameAuthor, rows[6]];
  const evidence = books.map((row) => review(row));
  const feel = { recordsStrict: vi.fn() };
  const shared = { load: vi.fn() };
  expect(await reviewBonus(new ReviewEvidence(evidence, model), books, [], feel, shared)).toBeUndefined();
  expect(feel.recordsStrict).not.toHaveBeenCalled();
  expect(shared.load).not.toHaveBeenCalled();
});

it('fails rather than scoring without the records it could not read', async () => {
  const feel = { recordsStrict: vi.fn(() => Promise.reject(new Error('database down'))) };
  const shared = { load: vi.fn(() => Promise.resolve(new Map())) };
  const evidence = new ReviewEvidence(
    rows.map((row) => review(row, { confirmed: ['inventive tools'], named: [], namedVectors: null })),
    model,
  );
  await expect(reviewBonus(evidence, rows, [], feel, shared)).rejects.toThrow('database down');
});
