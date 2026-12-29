import type { BookRecord } from '../pipeline/book-record';
import { workKey } from '../pipeline/work-identity';
import { describe, type BookPoint } from '../tastes/book-match';
import type { BookVectors } from '../tastes/book-vectors.service';
import type { PlacedBook } from '../tastes/commonness.service';
import type { BookCommonness } from '../tastes/phrase-commonness';
import type { MatchModel } from '../tastes/taste-settings.service';
import { hashReviewInput } from './my-review-prompt';
import type { MyReviewEvidence } from './my-reviews.service';

// One explicit mention carries twice the weight of an ordinary phrase because it comes from this reader.
const OWN_PHRASE_WEIGHT = 2;

export class ReviewEvidence {
  private readonly byKey = new Map<string, MyReviewEvidence>();
  private readonly byId = new Map<number, MyReviewEvidence>();

  constructor(rows: readonly MyReviewEvidence[], model: MatchModel) {
    for (const row of rows) {
      const { vectorModel, namedVectors } = row;
      const evidence = {
        ...row,
        namedVectors: vectorModel?.connectionId === model.connectionId && vectorModel.model === model.model ? namedVectors : null,
      };
      if (!(
        evidence.namedVectors?.length ||
        row.confirmed.length ||
        row.contradicted.length ||
        Object.keys(row.moods).length ||
        Object.keys(row.characters).length
      ))
        continue;
      this.byKey.set(row.workKey, evidence);
      this.byId.set(row.bookId, evidence);
    }
  }

  get size(): number {
    return this.byId.size;
  }

  of(work: PlacedBook['work'], bookId?: number): MyReviewEvidence | undefined {
    const key = workKey(work);
    const review = bookId === undefined ? this.byKey.get(key) : this.byId.get(bookId);
    return review?.workKey === key ? review : undefined;
  }
}

export function reviewFit(book: PlacedBook, vectors: BookVectors, common: BookCommonness, rarity: (phrase: Float32Array) => number): BookPoint {
  const { record, profile, phraseWeights, review } = book;
  if (!review) return describe(record, profile, vectors, common, phraseWeights);

  const named = namedPhrases(review, vectors.about.length);
  const kept = record.appeal.map(({ text }, i) => (review.contradicted.includes(text) ? -1 : i)).filter((i) => i >= 0);
  if (!kept.length && !named.length) kept.push(...record.appeal.keys());
  const answers = reviewAnswers(record, review);

  return describe(
    {
      ...record,
      answers,
      // A direct mention has full base weight before the review multiplier.
      appeal: [...kept.map((i) => record.appeal[i]), ...named.map(({ phrase }) => ({ ...phrase, spread: 'many' as const }))],
    },
    profile,
    { ...vectors, appeal: [...kept.map((i) => vectors.appeal[i]), ...named.map(({ vector }) => vector)] },
    { ...common, appeal: [...kept.map((i) => common.appeal[i]), ...named.map(({ vector }) => rarity(vector))] },
    [
      ...kept.map((i) => (phraseWeights?.[i] ?? 1) * (review.confirmed.includes(record.appeal[i].text) ? OWN_PHRASE_WEIGHT : 1)),
      ...named.map(() => OWN_PHRASE_WEIGHT),
    ],
  );
}

export function namedPhrases(review: MyReviewEvidence, size?: number) {
  return review.named.flatMap((phrase, i) => {
    const vector = review.namedVectors?.[i];
    return vector && (size === undefined || vector.length === size) ? [{ phrase, vector }] : [];
  });
}

export function reviewMark(review: MyReviewEvidence): string {
  const { confirmed, contradicted, moods, characters, named, namedVectors, vectorModel } = review;
  // Settled groups need reconsidering when their private evidence changes.
  return hashReviewInput(JSON.stringify([confirmed, contradicted, moods, characters, namedVectors && [named, vectorModel]]));
}

function reviewAnswers(record: BookRecord, { moods, characters }: MyReviewEvidence): BookRecord['answers'] {
  if (!Object.keys(moods).length && !Object.keys(characters).length) return record.answers;
  return {
    moods: { ...record.answers?.moods, ...moods },
    characters: { ...record.answers?.characters, ...characters },
    suits: record.answers?.suits ?? null,
  };
}
