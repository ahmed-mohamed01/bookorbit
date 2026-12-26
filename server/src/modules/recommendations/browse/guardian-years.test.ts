import { describe, expect, it } from 'vitest';

import type { StoredList } from '../lists/list-store.repository';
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
});
