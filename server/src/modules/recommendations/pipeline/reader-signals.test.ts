import { describe, expect, it } from 'vitest';

import { readIntensity, signalVerdict, usualIntensity } from './reader-signals';
import type { ReadingRow } from './seed-selection';

const baseRow: ReadingRow = {
  bookId: 1,
  groupKey: 'g1',
  title: 'Book',
  authors: ['Author'],
  seriesName: null,
  seriesIndex: null,
  audibleId: null,
  status: 'unread',
  rating: null,
  startedAt: null,
  finishedAt: null,
  statusChangedAt: null,
  ratedAt: null,
  firstSessionAt: null,
  lastSessionAt: null,
};

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const read = (over: Partial<ReadingRow>): ReadingRow => ({
  ...baseRow,
  status: 'read',
  firstSessionAt: day(1),
  finishedAt: day(11),
  readSeconds: 36_000,
  ...over,
});
const usual = 3_600;

describe('reader signals', () => {
  it('measures seconds read per day', () => {
    expect(readIntensity(read({}))).toBe(3_600);
    expect(readIntensity(read({ finishedAt: day(1) }))).toBe(36_000);
    expect(readIntensity(read({ readSeconds: 0 }))).toBeNull();
    expect(readIntensity(read({ firstSessionAt: null }))).toBeNull();
    expect(readIntensity(read({ firstSessionAt: day(20), finishedAt: day(11) }))).toBeNull();
  });

  it('counts calendar days, since a finish is stored as a date', () => {
    expect(readIntensity(read({ firstSessionAt: new Date('2026-01-01T09:00:00.000Z'), finishedAt: day(1) }))).toBe(36_000);
    expect(readIntensity(read({ firstSessionAt: new Date('2026-01-01T20:00:00.000Z'), finishedAt: day(3) }))).toBe(18_000);
    expect(readIntensity(read({ firstSessionAt: new Date('2026-01-02T04:00:00.000Z'), finishedAt: day(1) }))).toBe(36_000);
    expect(readIntensity(read({ firstSessionAt: new Date('2026-01-03T04:00:00.000Z'), finishedAt: day(1) }))).toBeNull();
  });

  it('needs five timed books before it knows the usual pace', () => {
    expect(usualIntensity(Array.from({ length: 4 }, () => read({})))).toBeNull();
    expect(usualIntensity(Array.from({ length: 5 }, () => read({})))).toBe(3_600);
  });

  it('takes the middle pace of five unsorted timed books', () => {
    const rows = [50_000, 10_000, 40_000, 20_000, 30_000].map((readSeconds) => read({ readSeconds }));
    expect(usualIntensity(rows)).toBe(3_000);
  });

  it('averages the two middle paces of six unsorted timed books', () => {
    const rows = [60_000, 30_000, 10_000, 50_000, 20_000, 40_000].map((readSeconds) => read({ readSeconds }));
    expect(usualIntensity(rows)).toBe(3_500);
  });

  it('lifts a re-read and a fast read, and never past 1', () => {
    expect(signalVerdict(0.6, read({ completedReads: 2 }), usual)).toBe(0.9);
    expect(signalVerdict(0.8, read({ readSeconds: 54_000 }), usual)).toBeCloseTo(0.9);
    expect(signalVerdict(0.95, read({ completedReads: 3, readSeconds: 90_000 }), usual)).toBe(1);
  });

  it('never lowers a verdict and never touches a dislike', () => {
    expect(signalVerdict(0.8, read({ readSeconds: 3_600 }), usual)).toBe(0.8);
    expect(signalVerdict(-0.8, read({ completedReads: 2, readSeconds: 90_000 }), usual)).toBe(-0.8);
    expect(signalVerdict(0.8, read({ readSeconds: 90_000 }), null)).toBe(0.8);
  });
});
