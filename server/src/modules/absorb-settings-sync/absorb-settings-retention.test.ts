import { describe, expect, it } from 'vitest';

import { selectAbsorbVersionsToDelete } from './absorb-settings-retention';

const now = new Date('2026-12-10T12:00:00Z');
const megabyte = 1024 * 1024;

function version(id: number, ageMinutes: number, bytes = 100) {
  return { id, createdAt: new Date(now.getTime() - ageMinutes * 60_000), bytes };
}

describe('selectAbsorbVersionsToDelete', () => {
  it('keeps only the newest 20 of 50 uploads in one hour', () => {
    const burst = Array.from({ length: 50 }, (_, age) => version(age, age));
    expect(selectAbsorbVersionsToDelete(burst.toReversed(), now)).toEqual(burst.slice(20).map(({ id }) => id));
  });

  it('keeps one per UTC day for 30 calendar days, including today', () => {
    const uploads = Array.from({ length: 40 }, (_, day) => [version(day * 2, day * 24 * 60), version(day * 2 + 1, day * 24 * 60 + 60)]).flat();
    const expected = [...uploads.slice(2, 60).filter(({ id }) => id % 2 === 1), ...uploads.slice(60)];
    expect(selectAbsorbVersionsToDelete(uploads, now)).toEqual(expected.map(({ id }) => id));
  });

  it('keeps the UTC daily pick even when a later burst fills all 20 recent slots', () => {
    const burst = Array.from({ length: 20 }, (_, age) => version(age, age));
    expect(selectAbsorbVersionsToDelete([...burst, version(20, 721), version(21, 722)], now)).toEqual([21]);
  });

  it('drops the oldest kept versions until the total is at most 10 MiB', () => {
    const uploads = [version(3, 0, 6 * megabyte), version(2, 1, 4 * megabyte), version(1, 2, 5 * megabyte)];
    expect(selectAbsorbVersionsToDelete(uploads, now)).toEqual([1]);
  });

  it('always keeps the newest, even when it is older than 30 days and larger than the cap', () => {
    expect(selectAbsorbVersionsToDelete([version(1, 50 * 24 * 60, 11 * megabyte)], now)).toEqual([]);
  });

  it('uses the higher ID to break timestamp ties', () => {
    expect(selectAbsorbVersionsToDelete([version(1, 0, 6 * megabyte), version(2, 0, 6 * megabyte)], now)).toEqual([1]);
  });
});
