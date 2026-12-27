import { describe, expect, it } from 'vitest';

import { selectAnchors } from './anchors';
import type { ReadingRow } from './seed-selection';

const now = new Date('2026-12-19T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

let nextId = 1;
const row = (overrides: Partial<ReadingRow>): ReadingRow => ({
  bookId: nextId++,
  groupKey: String(nextId),
  title: 'Book',
  authors: ['Author'],
  seriesName: null,
  seriesIndex: null,
  audibleId: null,
  status: 'read',
  rating: null,
  startedAt: null,
  finishedAt: daysAgo(10),
  statusChangedAt: daysAgo(10),
  ratedAt: null,
  firstSessionAt: null,
  lastSessionAt: null,
  ...overrides,
});

describe('selectAnchors', () => {
  it('counts a book being read once it is past a tenth, more past half', () => {
    const anchors = selectAnchors(
      [
        row({ title: 'Started', status: 'reading', progress: 5, lastSessionAt: daysAgo(1), finishedAt: null }),
        row({ title: 'Going', status: 'reading', progress: 30, lastSessionAt: daysAgo(0), finishedAt: null }),
        row({ title: 'Deep in', status: 'reading', progress: 70, lastSessionAt: daysAgo(0), finishedAt: null }),
      ],
      [],
      now,
    );
    expect(anchors.map(({ title }) => title)).toEqual(['Deep in', 'Going']);
    expect(anchors[0].weight).toBeCloseTo(1.2);
    expect(anchors[0].readingNow).toBe(true);
  });

  it('leaves out a single chapter of a serial', () => {
    const anchors = selectAnchors([row({ title: 'ONE PIECE Ch. 1189: King of the World' }), row({ title: 'Chapterhouse: Dune' })], [], now);
    expect(anchors.map(({ title }) => title)).toEqual(['Chapterhouse: Dune']);
  });

  it('drops a book left unread for a month', () => {
    expect(selectAnchors([row({ status: 'reading', progress: 40, lastSessionAt: daysAgo(45), finishedAt: null })], [], now)).toEqual([]);
  });

  it('gives no reading anchor to an open book with low stars or low enjoyment', () => {
    const lowRatings = [{ rating: 1 }, { rating: 2 }, { rating: 5, enjoyment: 3 }];
    const rows = lowRatings.map((rating) => row({ status: 'reading', progress: 40, lastSessionAt: now, finishedAt: null, ...rating }));
    expect(selectAnchors(rows, [], now)).toEqual([]);
  });

  it('keeps one anchor per series, its newest book', () => {
    const anchors = selectAnchors(
      [
        row({ title: 'Cradle 1', seriesName: 'Cradle', rating: 5, finishedAt: daysAgo(200) }),
        row({ title: 'Cradle 2', seriesName: 'Cradle', rating: 5, finishedAt: daysAgo(100) }),
      ],
      [],
      now,
    );
    expect(anchors.map(({ title }) => title)).toEqual(['Cradle 2']);
  });

  it('uses CAWPILE Enjoyment in place of stars', () => {
    const [loved] = selectAnchors([row({ rating: 3, enjoyment: 10, finishedAt: now })], [], now);
    const [disliked] = selectAnchors([row({ rating: 4, enjoyment: 1, finishedAt: now })], [], now);
    expect(loved.weight).toBeCloseTo(1);
    expect(disliked.weight).toBeCloseTo(-1);
  });

  it('adds likes and keeps disliked books as negative anchors', () => {
    const anchors = selectAnchors(
      [row({ title: 'Bad', rating: 1, finishedAt: now })],
      [{ title: 'Anathem', authors: ['Neal Stephenson'], seriesName: null, audibleId: null, workKey: 'k', createdAt: now }],
      now,
    );
    expect(anchors.map(({ title, weight }) => [title, Math.sign(weight)])).toEqual([
      ['Bad', -1],
      ['Anathem', 1],
    ]);
  });

  it('skips books on hold', () => {
    expect(selectAnchors([row({ status: 'on_hold', progress: 60, lastSessionAt: now, rating: 5 })], [], now)).toEqual([]);
  });
});
