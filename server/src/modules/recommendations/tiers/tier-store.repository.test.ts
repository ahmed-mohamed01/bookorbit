import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { discoverTierImport, discoverTierRatings, discoverTierSeries } from '../schema/discover.schema';
import { TierStoreRepository } from './tier-store.repository';

describe('tier replacement transaction', () => {
  it('replaces both tables and the import marker atomically, preserving the previous import on a failed insert', async () => {
    const data = {
      series: [{ id: '01NEW', title: 'New', author: 'Author', slug: 'new' }],
      lists: [Uint8Array.of(1)],
      ratings: 1,
    };
    const previous = new Map<unknown, unknown>([
      [discoverTierSeries, [{ id: '01OLD' }]],
      [discoverTierRatings, [{ seriesId: '01OLD' }]],
      [discoverTierImport, { series: 1 }],
    ]);
    let stored = previous;
    let fail = true;
    const transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) => {
      const pending = new Map(stored);
      const result = await run({
        execute: vi.fn(),
        delete: (table: unknown) => Promise.resolve(pending.delete(table)),
        insert: (table: unknown) => ({
          values: (values: unknown) => {
            if (fail && table === discoverTierRatings) throw new Error('write failed');
            pending.set(table, values);
            return { onConflictDoUpdate: vi.fn() };
          },
        }),
      });
      stored = pending;
      return result;
    });
    const store = new TierStoreRepository({ transaction } as unknown as NodePgDatabase);
    await expect(store.replace(data, false)).rejects.toThrow('write failed');
    expect(stored).toBe(previous);
    fail = false;
    await store.replace(data, false);
    expect(stored.get(discoverTierSeries)).toEqual(data.series);
    expect(stored.get(discoverTierRatings)).toEqual([{ listNumber: 0, seriesId: '01NEW', letter: 'S' }]);
    expect(stored.get(discoverTierImport)).toMatchObject({ series: 1, lists: 1, ratings: 1 });
    expect(transaction).toHaveBeenCalledTimes(2);
  });
});
