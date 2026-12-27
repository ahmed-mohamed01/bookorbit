import { describe, expect, it } from 'vitest';

import type { StoredList } from '../lists/list-store.repository';
import { otherListCounter } from '../lists/other-lists';
import { guardianHeaders } from './guardian-years';

const shared = { title: 'Systems of the World', authors: ['Anna Smith'], seriesName: null, seriesIndex: null };

function roundup(id: string, publishedAt: string, books = [shared]): StoredList {
  return {
    listId: `guardian:books/${id}`,
    source: 'guardian',
    title: `The Guardian: The best recent science fiction ${id}`,
    lane: null,
    year: null,
    publishedAt,
    url: `https://www.theguardian.com/books/${id}`,
    books,
    details: [],
    refreshedAt: new Date('2026-12-13'),
  };
}

describe('guardianHeaders', () => {
  it('makes one header per year with a shared book once, newest round-up first', () => {
    const other = { ...shared, title: 'One Sky', authors: ['Bo Lee'] };
    const headers = guardianHeaders(
      [roundup('a', '2025-03-01T00:00:00Z', [other]), roundup('b', '2025-06-01T00:00:00Z'), roundup('c', '2025-09-01T00:00:00Z', [shared, other])],
      new Date('2026-12-13'),
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ id: 'guardian:2025', kind: 'list', source: 'guardian', title: 'Guardian: best SFF of 2025', year: 2025 });
    expect(headers[0].items.map(({ title }) => title)).toEqual(['Systems of the World', 'One Sky']);
  });

  it('links a list labelled 2024 but published in January to its 2025 Guardian header', () => {
    const [header] = guardianHeaders([{ ...roundup('january', '2025-01-03T00:00:00Z'), year: 2024 }], new Date('2026-12-13'));
    expect(header.id).toBe('guardian:2025');
    expect(header.items[0].signals).toMatchObject([{ link: { kind: 'list', list: 'guardian', key: 'guardian', year: 2025 } }]);
  });

  it('puts the newest round-up of the current year first under its own title', () => {
    const headers = guardianHeaders(
      [roundup('old', '2026-02-01T00:00:00Z'), roundup('new', '2026-12-11T00:00:00Z'), roundup('past', '2024-12-11T00:00:00Z')],
      new Date('2026-12-13'),
    );
    expect(headers.map(({ id }) => id)).toEqual(['guardian:latest', 'guardian:2026', 'guardian:2024']);
    expect(headers[0]).toMatchObject({
      title: 'The Guardian: The best recent science fiction new',
      sourceUrl: 'https://www.theguardian.com/books/new',
      year: 2026,
    });
  });

  it('is empty without round-ups', () => {
    expect(guardianHeaders([], new Date())).toEqual([]);
  });

  it("names the year's row on each merged card and counts lists outside that year", () => {
    const lists = [
      roundup('a', '2025-03-01T00:00:00Z'),
      roundup('b', '2025-06-01T00:00:00Z'),
      roundup('c', '2024-06-01T00:00:00Z'),
      { ...roundup('npr', '2025-12-01T00:00:00Z'), listId: 'npr:2025:sff', source: 'npr' as const },
    ];
    const [year2025] = guardianHeaders(lists.slice(0, 3), new Date('2026-12-13'), otherListCounter(lists));
    expect(year2025.items[0].reason).toEqual({ kind: 'list', listTitle: 'Guardian: best SFF of 2025', otherListCount: 2 });
  });
});
