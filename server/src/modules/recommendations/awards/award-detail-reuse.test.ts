import { describe, expect, it, vi } from 'vitest';

import { unmatchedAwardItem } from './award-matcher.service';
import type { AwardBook } from './award-parser';
import { reusableAwardItems } from './award-detail-reuse';
import type { AwardItem, AwardStoreRepository, StoredAward } from './award-store.repository';
import { bookDetail } from './award-year';

const book: AwardBook = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' };
const other: AwardBook = { title: 'Shroud', authors: ['Adrian Tchaikovsky'], result: 'nominee' };
const now = new Date('2026-12-13T10:00:00Z');
const matched = (entry: AwardBook, failed = false): AwardItem => ({
  item: { ...unmatchedAwardItem(entry), coverUrl: `https://covers.test/${entry.title}` },
  matched: true,
  ...(failed ? { failed: true as const } : {}),
});

function setup() {
  const store = {
    latestCatalog: vi.fn<AwardStoreRepository['latestCatalog']>().mockResolvedValue([]),
    historyCatalog: vi.fn<AwardStoreRepository['historyCatalog']>().mockResolvedValue([]),
    find: vi.fn<AwardStoreRepository['find']>().mockResolvedValue(null),
    history: vi.fn<AwardStoreRepository['history']>().mockResolvedValue([]),
  };
  return { store, reuse: (books: AwardBook[]) => reusableAwardItems(store as unknown as AwardStoreRepository, 'hugo', books) };
}

describe('reusableAwardItems', () => {
  it('reads nothing for no books', async () => {
    const { store, reuse } = setup();
    await expect(reuse([])).resolves.toEqual([]);
    expect(store.latestCatalog).not.toHaveBeenCalled();
  });

  it("collects matches of the same work from other awards' latest and archived years, complete ones first", async () => {
    const { store, reuse } = setup();
    const latest: StoredAward = { awardId: 'nebula', year: 2026, items: [matched(book, true), matched(other)], refreshedAt: now };
    store.latestCatalog.mockResolvedValue([
      { awardId: 'nebula', year: 2026, books: [book, other] },
      { awardId: 'hugo', year: 2026, books: [book] },
      { awardId: 'clarke', year: 2026, books: [other] },
    ]);
    store.historyCatalog.mockResolvedValue([
      { awardId: 'locus_sf', year: 2024, books: [book] },
      { awardId: 'locus_sf', year: 2023, books: [book] },
    ]);
    store.find.mockResolvedValue(latest);
    store.history.mockResolvedValue([
      { awardId: 'locus_sf', year: 2024, books: [book], details: [bookDetail(matched(book), now)] },
      { awardId: 'locus_sf', year: 2023, books: [book], details: [null] },
    ]);

    const items = await reuse([book]);
    expect(store.find).toHaveBeenCalledExactlyOnceWith('nebula');
    expect(store.history).toHaveBeenCalledExactlyOnceWith('locus_sf', [2024, 2023]);
    expect(items.map(({ item, failed }) => [item.title, !!failed])).toEqual([
      [other.title, false],
      [book.title, false],
      [book.title, true],
    ]);
  });
});
