import { describe, expect, it, vi } from 'vitest';

import { AwardMentionsService, indexAwardMentions } from './award-mentions.service';
import type { AwardStoreRepository } from './award-store.repository';

const winner = { title: 'The Story (Book One)', authors: ['A. Pen Name', 'Real Person'], result: 'winner' as const };
const nominee = { title: 'Story: A Subtitle', authors: ['Real Person'], result: 'nominee' as const };

describe('Award mentions', () => {
  it('uses the same work rules for subtitles, pen names, authors and volume numbers', () => {
    const lookup = indexAwardMentions([
      { awardId: 'hugo', year: 2023, books: [winner] },
      { awardId: 'nebula', year: 2024, books: [nominee] },
    ]);
    expect(lookup({ title: 'Story: A Subtitle', authors: ['real person'] }).map(({ awardId }) => awardId)).toEqual(['hugo', 'nebula']);
    expect(lookup({ title: 'Story (Volume 1)', authors: ['A Pen-Name'] }).map(({ awardId }) => awardId)).toEqual(['hugo']);
    expect(lookup({ title: 'Story (Book Two)', authors: ['A. Pen Name'] })).toEqual([]);
    expect(lookup({ title: 'Story', authors: ['A Different Author'] })).toEqual([]);
  });

  it('exposes the books from every catalog year', () => {
    const earlierBook = { ...nominee, title: 'An Earlier Story' };
    const lookup = indexAwardMentions([
      { awardId: 'hugo', year: 2022, books: [earlierBook] },
      { awardId: 'hugo', year: 2023, books: [winner] },
      { awardId: 'nebula', year: 2024, books: [nominee] },
    ]);
    expect(lookup.books).toEqual([earlierBook, winner, nominee]);
  });

  it('returns no details when they cannot be read', async () => {
    const store = { matchedItems: vi.fn().mockRejectedValue(new Error('Database unavailable')) };
    const service = new AwardMentionsService(store as unknown as AwardStoreRepository);
    await expect(service.details(['A Story'])).resolves.toEqual([]);
  });

  it('shares a warm index and sees another process’s save within one minute', async () => {
    vi.useFakeTimers();
    try {
      const store = {
        latestCatalog: vi.fn<AwardStoreRepository['latestCatalog']>().mockResolvedValue([]),
        historyCatalog: vi.fn<AwardStoreRepository['historyCatalog']>().mockResolvedValue([]),
      };
      const service = new AwardMentionsService(store as unknown as AwardStoreRepository);
      const [first, second] = await Promise.all([service.lookup(), service.lookup()]);
      expect(first).toBe(second);
      expect(first(winner)).toEqual([]);
      store.historyCatalog.mockResolvedValue([{ awardId: 'hugo', year: 2023, books: [winner] }]);
      vi.advanceTimersByTime(59_999);
      expect((await service.lookup())(winner)).toEqual([]);
      expect(store.historyCatalog).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1);
      expect((await service.lookup())(winner)).toMatchObject([{ awardId: 'hugo', year: 2023 }]);
      expect(store.historyCatalog).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
