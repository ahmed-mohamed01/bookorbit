import { describe, expect, it } from 'vitest';

import { buildItem, rankPick, type BuiltSection } from '../pipeline/pick-scoring';
import { seedVoices } from '../pipeline/seed-voices';
import { workKey } from '../pipeline/work-identity';
import { readingRow } from '../tastes/testing';
import { latelyBooks, latelyBonus, latelySections } from './lately';
import { LATELY_ROW_ID, TASTE_HIGHLY_ID } from './taste-row-ids';
import { fitBook, ownWork, pointAt, SCALE, scoredPick } from './testing';

const now = new Date('2026-12-12T12:00:00Z');
const dayAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const from = (title: string, bookId: number, days: number) =>
  readingRow(title, { bookId, authors: ownWork(title).authors, finishedAt: dayAgo(days) });

const row = (id: string, titles: string[], kind: BuiltSection['kind'] = 'genre'): BuiltSection => ({
  id,
  kind,
  title: id,
  items: titles.map((title) => buildItem(rankPick(scoredPick(title), seedVoices([])), undefined, { weights: new Map() } as never, new Map())),
});

describe('recent reading', () => {
  it('uses dated finishes and actual reading past a quarter, once per series', () => {
    const series = { seriesName: 'Kite Landing', authors: ['Dara Reed'] };
    const newest = readingRow('Second Kite', { ...series, finishedAt: dayAgo(1), bookId: 2 });
    const third = readingRow('Wells in the Steppe', { status: 'reading', progress: 26, lastSessionAt: dayAgo(3), bookId: 3 });
    const older = from('Another Coast', 4, 90);
    const rows = [
      { ...newest, title: 'First Kite', finishedAt: dayAgo(2), bookId: 1 },
      newest,
      third,
      older,
      from('Old Sundial', 5, 91),
      { ...from('Left Behind', 6, 0), status: 'abandoned', progress: 80, lastSessionAt: now } as const,
      { ...from('Wrong Turn', 7, 0), rating: 2 },
      { ...from('Dismissed Map', 8, 1) },
      readingRow('Fresh Paint', { status: 'reading', progress: 25, lastSessionAt: now }),
      readingRow('Untracked Charter', { status: 'reading', progress: 90, statusChangedAt: now }),
    ];
    expect(latelyBooks(rows, ({ bookId }) => bookId === 8, now)).toEqual([newest, third, older]);
    expect(latelyBooks([newest], () => false, now)).toEqual([]);
  });

  it('uses the best decayed match and gives only a nonnegative bonus', () => {
    expect(latelyBonus([0.5, 2, -8])).toBeCloseTo((2 * 0.92 * 0.2) / 2.5);
    expect(latelyBonus([null, -3])).toBe(0);
    expect(latelyBonus([4])).toBe(0.2);
  });

  it('adds a third row from existing eligible picks and compares nonfiction to the book itself', () => {
    const sources = [from('Harbours at Dawn', 1, 1), from('Moss Ledger', 2, 3)];
    const fits = [
      fitBook('Harbours at Dawn', 0),
      fitBook('Moss Ledger', 180, { point: pointAt(180, { kind: 'nonfiction' }) }),
      fitBook('Red Quay', 1),
      fitBook('Breakwater Rain', 10),
      fitBook('Distant Jetty', 15),
      fitBook('Small Ferns', 179, { point: pointAt(179, { kind: 'nonfiction' }) }),
      fitBook('Counting Lichens', 172, { point: pointAt(172, { kind: 'nonfiction' }) }),
      fitBook('Unbacked Peat', 180, { point: pointAt(180, { kind: 'nonfiction' }) }),
    ];
    const fit = { scale: SCALE, books: new Map(fits.map((book) => [book.key, book])) };
    const base = [
      row('for_you', ['Distant Jetty'], 'for_you'),
      row(TASTE_HIGHLY_ID, ['Red Quay']),
      row('taste:field', ['Small Ferns', 'Counting Lichens']),
      row('taste:shore', ['Breakwater Rain', 'Red Quay']),
      row('outside-usual', ['Unbacked Peat']),
    ];
    const result = latelySections(base, sources, fit);
    expect(result.map(({ id }) => id)).toEqual(['for_you', TASTE_HIGHLY_ID, LATELY_ROW_ID, 'taste:shore', 'taste:field', 'outside-usual']);
    expect(result[2].subtitle).toBe('Close to Harbours at Dawn and Moss Ledger, which you read lately');
    expect(result[2].items.map(({ title }) => title)).toEqual(['Red Quay', 'Small Ferns', 'Breakwater Rain', 'Counting Lichens']);
    for (const section of base) {
      expect(
        result
          .find(({ id }) => id === section.id)
          ?.items.map(workKey)
          .sort(),
      ).toEqual(section.items.map(workKey).sort());
    }
    expect(latelySections(base, sources.slice(0, 1), fit)).toBe(base);
    const short = base.filter(({ id }) => id !== 'taste:field');
    expect(latelySections(short, sources, fit).some(({ id }) => id === LATELY_ROW_ID)).toBe(false);
  });
});
