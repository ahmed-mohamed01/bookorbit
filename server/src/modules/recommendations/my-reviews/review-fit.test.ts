import { expect, it } from 'vitest';

import { workKey } from '../pipeline/work-identity';
import { describe } from '../tastes/book-match';
import type { PlacedBook } from '../tastes/commonness.service';
import type { BookCommonness } from '../tastes/phrase-commonness';
import { record } from '../tastes/testing';
import { unit } from '../tastes/vector-math';
import type { MyReviewEvidence } from './my-reviews.service';
import { ReviewEvidence, reviewFit } from './review-fit';

const work = { title: 'Lantern City Apprentices', authors: ['Jessa Motewell'] };
const model = { connectionId: 1, model: 'fixture' };
const high = { value: 1, confidence: 1 };
const low = { value: 0.1, confidence: 1 };
const story = record(['generous rivals', 'spirited debate', 'grim evenings'], [], {
  answers: { suits: 'A long weekend.', moods: { funny: low }, characters: { drives: low, growth: high } },
});
const book: PlacedBook = { work, record: story, profile: null, seriesName: null };
const vectors = {
  about: Float32Array.of(1, 0, 0, 0),
  appeal: [Float32Array.of(1, 0, 0, 0), Float32Array.of(0, 1, 0, 0), Float32Array.of(0, 0, 1, 0)],
  putOffs: [],
};
const common: BookCommonness = {
  ready: true,
  usual: { appeal: new Float32Array(4), about: new Float32Array(4), putOffs: new Float32Array(4), answers: Array<number>(19).fill(0.5) },
  appeal: [1, 1, 1],
  putOffs: [],
};
const review: MyReviewEvidence = {
  bookId: 1,
  workKey: workKey(work),
  named: [{ text: 'playful apprentices', letter: 'c' }],
  vectorModel: model,
  namedVectors: [Float32Array.of(0, 0, 0, 1)],
  moods: { funny: high },
  characters: { drives: high },
  confirmed: [story.appeal[0].text],
  contradicted: [story.appeal[2].text],
};

it('weighs confirmed and named phrases twice, omits contradicted phrases and replaces only given answers', () => {
  const point = reviewFit({ ...book, review }, vectors, common, () => 1);
  expect(point.readers).toEqual(unit(Float32Array.of(2, 1, 0, 2)));
  const expected = describe(
    {
      ...story,
      answers: { moods: { funny: high }, characters: { drives: high, growth: high }, suits: story.answers!.suits },
    },
    null,
    vectors,
    common,
  );
  expect(point.answers).toEqual(expected.answers);
});

it('ignores named vectors from a different connection or model and keeps the shared vector when all phrases would be removed', () => {
  const all = { ...review, confirmed: [], contradicted: story.appeal.map(({ text }) => text) };
  for (const current of [
    { ...model, connectionId: 2 },
    { ...model, model: 'another' },
  ]) {
    const review = new ReviewEvidence([all], current).of(work, 1);
    const point = reviewFit({ ...book, review }, vectors, common, () => 1);
    expect(point.readers).toEqual(describe(story, null, vectors, common).readers);
    expect(point.answers).not.toEqual(describe(story, null, vectors, common).answers);
  }
});
