import { describe, expect, it } from 'vitest';

import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { ReadingRow } from './seed-selection';
import { nextSeriesItems, seriesCandidates } from './series-picks';

const volume = (index: string): DiscoverTitle => ({
  asin: index,
  title: `Series volume ${index}`,
  subtitle: null,
  authors: ['Writer'],
  language: 'english',
  series: [{ asin: null, name: 'Series Name', index }],
  coverUrl: null,
  year: null,
  description: null,
  adult: false,
  deliveryType: null,
  ratingCount: 0,
  rating: null,
  genres: [],
});

let id = 0;
const row = (index: string, overrides: Partial<ReadingRow> = {}): ReadingRow => ({
  bookId: ++id,
  groupKey: index,
  title: volume(index).title,
  authors: ['Writer'],
  seriesName: 'Series Name',
  seriesIndex: index,
  audibleId: null,
  status: 'read',
  rating: null,
  startedAt: null,
  finishedAt: new Date('2026-12-18'),
  statusChangedAt: null,
  ratedAt: null,
  firstSessionAt: null,
  lastSessionAt: null,
  ...overrides,
});

describe('next series picks', () => {
  it('takes the first candidate above the highest finish, including a fractional volume', () => {
    const rows = [row('1'), row('2', { finishedAt: new Date('2026-12-17') })];
    const candidates = seriesCandidates(rows, [], ['3', '02', '2.5', '1.5'].map(volume));
    expect(nextSeriesItems(candidates, []).map(({ seriesIndex }) => seriesIndex)).toEqual(['2.5']);
    expect(nextSeriesItems(seriesCandidates([row('1')], [], [volume('2')]), [])).toMatchObject([{ seriesIndex: '2' }]);
  });

  it('does not skip an owned next volume to offer a later one', () => {
    const candidates = seriesCandidates([row('2')], [], ['3', '2.5'].map(volume));
    const owned = candidates.find(({ index }) => index === '2.5')!.item;
    expect(nextSeriesItems(candidates, [owned])).toEqual([]);
  });

  it('does not jump a gap when the next volume is missing', () => {
    expect(nextSeriesItems(seriesCandidates([row('2')], [], [volume('5')]), [])).toEqual([]);
  });

  it('blocks continuation for a low-rated alternate edition or an abandoned volume at or above the highest finish', () => {
    const finished = row('2');
    const stopRows = [
      row('02', { status: 'unread', rating: 1, finishedAt: null }),
      row('2', { status: 'unread', rating: 1, seriesName: null, seriesIndex: null, finishedAt: null }),
      row('3', { status: 'abandoned', finishedAt: null }),
      row('3', { status: 'reading', rating: 2, seriesIndex: null, finishedAt: null }),
    ];
    for (const stop of stopRows) {
      expect(seriesCandidates([finished, stop], [], [volume('3')])).toEqual([]);
    }
    expect(seriesCandidates([finished, row('1', { rating: 1, finishedAt: new Date('2026-12-19') })], [], [volume('3')])).toHaveLength(1);
  });
});
