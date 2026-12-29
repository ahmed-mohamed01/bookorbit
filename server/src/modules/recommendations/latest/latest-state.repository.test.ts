import { describe, expect, it, vi } from 'vitest';

import { LatestStateRepository } from './latest-state.repository';

const now = new Date('2026-12-26T12:00:00Z');

describe('LatestStateRepository.see', () => {
  it('dates a new entry from when its source says it was first there, never later than now', async () => {
    const earlier = '2026-12-17T12:00:00.000Z';
    const row = { cardId: 'list:web:a', firstSeenAt: new Date('2026-12-20T12:00:00Z'), baseline: false, entries: { old: earlier } };
    const update = vi.fn(() => ({ where: () => Promise.resolve() }));
    const tx = {
      execute: vi.fn(() => Promise.resolve()),
      select: () => ({ from: () => ({ where: () => Promise.resolve([row]), limit: () => Promise.resolve([row]) }) }),
      update: () => ({ set: update }),
    };
    const store = new LatestStateRepository({ transaction: (run: (value: typeof tx) => unknown) => run(tx) } as never);

    const seen = await store.see(
      [
        {
          id: row.cardId,
          entries: ['old', 'late', 'fresh', 'ahead'],
          seen: { old: now.toISOString(), late: earlier, ahead: '2027-01-01T00:00:00.000Z' },
        },
      ],
      now,
    );

    expect(seen.get(row.cardId)?.entries).toEqual({ old: earlier, late: earlier, fresh: now.toISOString(), ahead: now.toISOString() });
  });
});
