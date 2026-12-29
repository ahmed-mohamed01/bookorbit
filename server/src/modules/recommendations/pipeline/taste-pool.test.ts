import { describe, expect, it } from 'vitest';

import type { ReadingRow } from './seed-selection';
import { ABANDONED_VERDICT, DISMISSED_VERDICT, MAX_POOL_DISLIKES, selectPool } from './taste-pool';

const now = new Date('2026-12-19T00:00:00Z');
let id = 0;
function row(title: string, overrides: Partial<ReadingRow> = {}): ReadingRow {
  return {
    bookId: ++id,
    groupKey: `g${id}`,
    title,
    authors: ['Author'],
    seriesName: null,
    seriesIndex: null,
    audibleId: null,
    status: 'read',
    rating: null,
    startedAt: null,
    finishedAt: new Date('2026-12-01T00:00:00Z'),
    statusChangedAt: null,
    ratedAt: null,
    firstSessionAt: null,
    lastSessionAt: null,
    ...overrides,
  };
}

describe('selectPool', () => {
  it('lifts an unrated re-read only when reader signals are enabled', () => {
    const rows = [row('Re-read', { completedReads: 2 })];
    const [defaultMember] = selectPool(rows, [], now);
    const [withSignals] = selectPool(rows, [], now, [], { readerSignals: true });
    expect(defaultMember.verdict).toBeCloseTo(0.6);
    expect(withSignals.verdict).toBeGreaterThan(defaultMember.verdict);
  });

  it('keeps the in-progress verdict for a book with two completed reads', () => {
    const rows = [row('Open reread', { status: 'rereading', finishedAt: null, progress: 40, lastSessionAt: now, completedReads: 2 })];
    const [member] = selectPool(rows, [], now, [], { readerSignals: true });
    expect(member.verdict).toBe(0.3);
  });

  it('lifts a fast read using the usual pace of the supplied books', () => {
    const firstSessionAt = new Date('2026-11-21T00:00:00Z');
    const rows = [36_000, 38_000, 34_000, 37_000, 35_000].map((readSeconds, index) =>
      row(`Timed book ${index + 1}`, { firstSessionAt, readSeconds }),
    );
    rows.push(row('Fast read', { firstSessionAt, readSeconds: 55_000 }));
    const baseline = selectPool(rows, [], now).find(({ title }) => title === 'Fast read')!;
    const fast = selectPool(rows, [], now, [], { readerSignals: true }).find(({ title }) => title === 'Fast read')!;
    expect(fast.verdict).toBeCloseTo(baseline.verdict + 0.1);
  });

  it('keeps every opinion, loved to disliked, not just the recent few', () => {
    const pool = selectPool(
      [
        row('Loved', { rating: 5 }),
        row('Old love', { rating: 5, finishedAt: new Date('2022-01-01T00:00:00Z') }),
        row('Disliked', { rating: 1 }),
        row('Dropped', { status: 'abandoned', finishedAt: null, statusChangedAt: new Date('2026-11-01T00:00:00Z') }),
        row('Unread', { status: 'unread', finishedAt: null }),
      ],
      [],
      now,
    );
    const byTitle = new Map(pool.map((member) => [member.title, member]));
    expect(byTitle.get('Loved')?.verdict).toBe(1);
    expect(byTitle.get('Old love')?.weight).toBeGreaterThan(0.2);
    expect(byTitle.get('Disliked')?.verdict).toBe(-1);
    expect(byTitle.get('Dropped')?.verdict).toBeLessThan(0);
    expect(byTitle.has('Unread')).toBe(false);
  });

  it('counts a series once, as its newest book, judged by its ratings', () => {
    const series = (index: number, rating: number) =>
      row(`Hunter ${index}`, { seriesName: 'The Primal Hunter', rating, finishedAt: new Date(`2026-0${index}-01T00:00:00Z`) });
    const pool = selectPool([series(1, 5), series(2, 4), series(3, 5)], [], now);
    expect(pool).toHaveLength(1);
    expect(pool[0].title).toBe('Hunter 3');
    expect(pool[0].verdict).toBeCloseTo((1 + 0.8 + 1) / 3);
  });

  it('counts a series read three books deep as a strong like, even unrated', () => {
    const series = (index: number) => row(`Ant ${index}`, { seriesName: 'Chrysalis', finishedAt: new Date(`2026-0${index}-01T00:00:00Z`) });
    const [member] = selectPool([series(1), series(2), series(3)], [], now);
    expect(member.verdict).toBeCloseTo(0.8);
    const [single] = selectPool([row('One finish')], [], now);
    expect(single.verdict).toBeCloseTo(0.6);
  });

  it('names a liked series after a liked volume even when a later volume was dismissed', () => {
    const rows = [1, 2, 3].map((index) => row(`Hunter ${index}`, { seriesName: 'Hunter', rating: 5 }));
    const [member] = selectPool(rows, [], now, [{ title: 'Hunter 4', authors: ['Author'], seriesName: 'Hunter', createdAt: now }]);
    expect(rows.map(({ title }) => title)).toContain(member.title);
    // Only the dismissed volume is turned down: the ratings still decide for the series.
    expect(member.verdict).toBeCloseTo(1);
  });

  it('keeps low-rated open books neutral and fades a highly rated open book like any other reading', () => {
    const reading = (title: string, overrides: Partial<ReadingRow>) =>
      row(title, { status: 'reading', progress: 40, lastSessionAt: now, finishedAt: null, ...overrides });
    const pool = selectPool(
      [
        reading('One star', { rating: 1 }),
        reading('Two stars', { rating: 2 }),
        reading('Low enjoyment', { rating: 5, enjoyment: 3 }),
        reading('Rereading with no finish', { status: 'rereading', rating: 2 }),
        reading('Currently reading', { rating: 5 }),
        reading('Idle', { rating: 5, lastSessionAt: new Date('2026-11-01') }),
      ],
      [],
      now,
    );
    expect(pool).toEqual([expect.objectContaining({ title: 'Currently reading', verdict: 0.3, weight: 0.2 })]);
  });

  it('fades a rating from when it was given, so rating an old favourite brings it back', () => {
    const finishedLongAgo = new Date('2019-01-01T00:00:00Z');
    const [ratedNow] = selectPool([row('Mistborn', { rating: 5, finishedAt: finishedLongAgo, ratedAt: new Date('2026-12-18T00:00:00Z') })], [], now);
    const [recentFiller] = selectPool([row('Filler', { finishedAt: new Date('2026-12-18T00:00:00Z') })], [], now);
    const [reading] = selectPool(
      [row('Current', { status: 'reading', finishedAt: null, progress: 40, lastSessionAt: new Date('2026-12-18T00:00:00Z') })],
      [],
      now,
    );
    expect(ratedNow.weight).toBeGreaterThan(0.95);
    expect(recentFiller.weight).toBeLessThan(0.45);
    expect(reading.weight).toBeLessThan(recentFiller.weight);
  });

  it('keeps a series the reader finished and never rated a like after one volume is turned down', () => {
    const volumes = Array.from({ length: 5 }, (_, index) => row(`Carl ${index + 1}`, { seriesName: 'Carl', seriesIndex: String(index + 1) }));
    const dismissal = { title: 'Carl 6', authors: ['Author'], seriesName: 'Carl', createdAt: now };
    expect(selectPool(volumes, [], now, [dismissal])).toMatchObject([{ verdict: 0.8 }]);
    expect(selectPool([], [], now, [dismissal])).toMatchObject([{ verdict: DISMISSED_VERDICT }]);
  });

  it('can omit in-progress verdicts while keeping explicit abandoned marks and dismissals', () => {
    const pool = selectPool(
      [
        row('Reading', { status: 'reading', finishedAt: null, progress: 50, lastSessionAt: now }),
        row('Explicitly abandoned', { status: 'abandoned', finishedAt: null, statusChangedAt: now }),
        row('Finished and rated', { rating: 5 }),
      ],
      [],
      now,
      [{ title: 'Not interested', authors: ['Author'] }],
      { includeReading: false },
    );
    expect(pool.map(({ title }) => title)).toEqual(expect.arrayContaining(['Explicitly abandoned', 'Finished and rated', 'Not interested']));
    expect(pool).toHaveLength(3);
  });

  it('counts an abandoned mark and a turned-down pick as dislikes, but never a long pause', () => {
    const pool = selectPool(
      [
        row('Dropped', { status: 'abandoned', finishedAt: null }),
        row('Paused', { status: 'reading', finishedAt: null, progress: 30, lastSessionAt: new Date('2025-01-01T00:00:00Z') }),
      ],
      [],
      now,
      [{ title: 'Mage Tank', authors: ['Cornman'], seriesName: 'Mage Tank' }],
    );
    expect(pool.find(({ title }) => title === 'Dropped')?.verdict).toBe(ABANDONED_VERDICT);
    expect(pool.find(({ title }) => title === 'Mage Tank')?.verdict).toBe(DISMISSED_VERDICT);
    expect(pool.find(({ title }) => title === 'Paused')?.verdict ?? 0).toBeGreaterThanOrEqual(0);
  });

  it('stops counting a book being read once the reader has not touched it for a month, as the anchors do', () => {
    const reading = (title: string, at: Partial<ReadingRow>) => row(title, { status: 'reading', finishedAt: null, progress: 40, ...at });
    const pool = selectPool(
      [
        reading('Active', { lastSessionAt: new Date('2026-12-14T00:00:00Z') }),
        reading('Stale', { lastSessionAt: new Date('2026-11-01T00:00:00Z') }),
        reading('Started recently', { statusChangedAt: new Date('2026-12-12T00:00:00Z') }),
        reading('Started long ago', { statusChangedAt: new Date('2026-06-01T00:00:00Z') }),
        reading('No date', {}),
        row('Rereading stale', { status: 'rereading', finishedAt: null, progress: 40, lastSessionAt: new Date('2026-10-01T00:00:00Z') }),
      ],
      [],
      now,
    );
    const byTitle = new Map(pool.map((member) => [member.title, member]));
    expect([...byTitle.keys()].sort()).toEqual(['Active', 'Started recently']);
    expect(byTitle.get('Active')!.weight).toBeLessThan(0.2);
    expect(byTitle.get('Active')!.weight).toBeGreaterThan(byTitle.get('Started recently')!.weight);
  });

  it('fades a dismissal from the day it was made, like a rating, so an old one never outranks fresh opinions', () => {
    const dismissal = (title: string, createdAt: Date | null) => ({ title, authors: [`${title} author`], seriesName: null, createdAt });
    const pool = selectPool(
      [
        row('Recent finish', { finishedAt: new Date('2026-12-10T00:00:00Z') }),
        row('Old rating', { rating: 1, finishedAt: new Date('2023-12-19T00:00:00Z') }),
      ],
      [],
      now,
      [dismissal('Fresh no', new Date('2026-12-18T00:00:00Z')), dismissal('Old no', new Date('2020-01-01T00:00:00Z')), dismissal('Undated no', null)],
    );
    const byTitle = new Map(pool.map((member) => [member.title, member]));
    expect(byTitle.get('Fresh no')).toMatchObject({ verdict: DISMISSED_VERDICT });
    expect(byTitle.get('Fresh no')!.weight).toBeCloseTo(0.8, 2);
    expect(byTitle.get('Old no')!.weight).toBeCloseTo(0.8 * 0.6);
    expect(byTitle.get('Undated no')!.weight).toBeCloseTo(0.8 * 0.6);
    expect(byTitle.get('Old no')!.weight).toBeLessThan(byTitle.get('Old rating')!.weight);
    expect(pool.map(({ title }) => title).indexOf('Old no')).toBeGreaterThan(pool.map(({ title }) => title).indexOf('Old rating'));
  });
  it('keeps room for what the reader likes when they have turned down many picks', () => {
    const liked = Array.from({ length: 160 }, (_, index) => row(`Liked ${index}`, { rating: 4, ratedAt: new Date('2025-12-19T00:00:00Z') }));
    const dismissed = Array.from({ length: 150 }, (_, index) => ({
      title: `No ${index}`,
      authors: [`No author ${index}`],
      seriesName: null,
      createdAt: new Date('2026-12-18T00:00:00Z'),
    }));
    const pool = selectPool(liked, [], now, dismissed);
    expect(pool.filter(({ verdict }) => verdict < 0)).toHaveLength(MAX_POOL_DISLIKES);
    expect(pool.filter(({ verdict }) => verdict > 0)).toHaveLength(150);
    expect(pool).toHaveLength(200);
  });
});
