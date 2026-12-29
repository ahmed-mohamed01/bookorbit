import type { BookRecord } from './book-record';
import type { ReadingRow } from './seed-selection';

export const CAWPILE_MIDDLE = 5.5;
export const CAWPILE_SWING = 0.5;

export function appealWeights(record: BookRecord, row: Pick<ReadingRow, 'cawpile' | 'cawpileVariant'>): number[] {
  const { cawpile, cawpileVariant } = row;
  if (!cawpile || cawpileVariant !== record.kind) return record.appeal.map(() => 1);

  return record.appeal.map(({ letter }) => {
    const score = letter === null ? undefined : cawpile[letter];
    if (typeof score !== 'number' || !Number.isFinite(score)) return 1;

    return 1 + (CAWPILE_SWING * (score - CAWPILE_MIDDLE)) / 4.5;
  });
}
