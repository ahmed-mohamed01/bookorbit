import { readFileSync } from 'node:fs';

import { isRecord } from '../modules/ai/adapters/ai-adapter-common';
import { validateJson } from '../modules/ai/ai-json';
import type { BookRecord } from '../modules/recommendations/pipeline/book-record';
import type { FeelService } from '../modules/recommendations/feel/feel.service';
import { readReview, REVIEW_SCHEMA, reviewRecord, reviewText } from '../modules/recommendations/my-reviews/my-review-prompt';
import type { MyReviewEvidence, ReviewReader } from '../modules/recommendations/my-reviews/my-reviews.service';
import type { ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import { unpackVectors } from '../modules/recommendations/tastes/vector-math';

export function readReviewFile(file: string): unknown[] {
  try {
    const entries: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(entries)) return entries;
  } catch {
    // Parser errors can echo the input.
  }
  throw new Error('Could not read the review file as a JSON array.');
}

export async function replayReviews(
  entries: unknown[],
  rows: readonly ReadingRow[],
  feel: Pick<FeelService, 'records'>,
  userId: number,
  message: (message: string) => void,
): Promise<ReviewReader> {
  const matched = new Map(rows.map((row) => [workKey(row), row]));
  const inputs = entries.flatMap((entry, index) => {
    const skipped = (why: string) => {
      message(`Review entry ${index + 1} skipped: ${why}.`);
      return [];
    };
    if (!isRecord(entry) || entry.extraction == null) return skipped('no saved extraction');
    const { title, author, text, extraction } = entry;
    const review = typeof text === 'string' ? reviewText(text) : null;
    if (typeof title !== 'string' || typeof author !== 'string' || !review) return skipped('invalid review entry');
    if (validateJson(extraction, REVIEW_SCHEMA) !== null) return skipped('invalid saved extraction');
    const key = workKey({ title, authors: [author] });
    const row = matched.get(key);
    return row ? [{ entry, index, extraction, review, key, row }] : skipped('book does not match the reader history');
  });
  const records = inputs.length ? await feel.records(inputs.map(({ row }) => row)) : new Map<string, BookRecord>();
  const found = new Map<number, MyReviewEvidence>();
  for (const { entry, index, extraction, review, key, row } of inputs) {
    const record = records.get(key);
    const evidence = record && readReview(extraction, reviewRecord(record), review);
    if (!evidence) {
      message(`Review entry ${index + 1} skipped: no usable saved record.`);
      continue;
    }
    const { vectorModel, vectors } = entry;
    const model =
      isRecord(vectorModel) && typeof vectorModel.connectionId === 'number' && typeof vectorModel.model === 'string'
        ? { connectionId: vectorModel.connectionId, model: vectorModel.model }
        : null;
    found.set(row.bookId, {
      ...evidence,
      bookId: row.bookId,
      workKey: key,
      vectorModel: model,
      namedVectors: model && typeof vectors === 'string' ? unpackVectors(vectors, evidence.named.length) : null,
    });
  }
  return {
    readForUser: (id) => (id === userId ? found.values() : []),
  };
}
