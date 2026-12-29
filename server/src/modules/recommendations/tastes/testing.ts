import { vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import { RECORD_VERSION, type BookRecord, type RecordSpread } from '../pipeline/book-record';
import type { ReadingRow } from '../pipeline/seed-selection';
import { TASTE_SETTINGS_KEY, TasteSettingsService } from './taste-settings.service';
import { unit } from './vector-math';

export const TEST_MODEL = 'vendor/embed-8b';

export function memoryCache() {
  const memory = new MemoryDiscoverCache();
  const markAllDue = vi.fn(() => Promise.resolve());
  return { memory, markAllDue, cache: Object.assign(memory, { markAllDue }) as unknown as DiscoverStoreRepository };
}

export async function chooseModel(memory: MemoryDiscoverCache, model = TEST_MODEL): Promise<void> {
  await memory.set(...TASTE_SETTINGS_KEY, { enabled: true, connectionId: 1, model });
}

export function tasteSettings(cache: DiscoverStoreRepository): TasteSettingsService {
  return new TasteSettingsService(cache, { getRow: () => Promise.resolve({ id: 1 }) } as never);
}

export function record(appeal: string[], putOffs: string[] = [], change: Partial<BookRecord> = {}, spread: RecordSpread = 'many'): BookRecord {
  const points = (texts: string[]) => texts.map((text) => ({ text, spread, letter: null }));
  return {
    version: RECORD_VERSION,
    kind: 'fiction',
    about: 'A crew crosses the desert.',
    subgenres: [],
    appeal: points(appeal),
    putOffs: points(putOffs),
    tags: [],
    known: 'well',
    reviewsRead: 20,
    ...change,
  };
}

/** A stand-in for an embedding: the same text always gives the same direction, and different texts nearly unrelated ones. */
export function textVector(text: string, size = 1024): Float32Array {
  let state = 2_166_136_261;
  for (const char of text) state = Math.imul(state ^ char.codePointAt(0)!, 16_777_619) >>> 0;
  const vector = Float32Array.from({ length: size }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296 - 0.5;
  });
  return unit(vector)!;
}

export function readingRow(title: string, change: Partial<ReadingRow> = {}): ReadingRow {
  return {
    bookId: 1,
    groupKey: title,
    title,
    authors: ['A Writer'],
    seriesName: null,
    seriesIndex: null,
    audibleId: null,
    status: 'read',
    rating: null,
    startedAt: null,
    finishedAt: null,
    statusChangedAt: null,
    ratedAt: null,
    firstSessionAt: null,
    lastSessionAt: null,
    ...change,
  };
}
