import { DAY_MS } from '../discover.constants';
import type { ReadingRow } from './seed-selection';

export const REREAD_VERDICT_FLOOR = 0.9;
export const FAST_PACE_FACTOR = 1.5;
export const FAST_PACE_LIFT = 0.1;
export const MIN_PACE_BOOKS = 5;

/** Seconds read per UTC day (minimum one), or null for missing dates, no time read, or a day difference below -1. */
export function readIntensity(row: ReadingRow): number | null {
  const { firstSessionAt, finishedAt, readSeconds } = row;
  if (!firstSessionAt || !finishedAt || readSeconds == null || readSeconds <= 0) return null;
  const firstDay = Math.floor(firstSessionAt.getTime() / DAY_MS);
  const finishDay = Math.floor(finishedAt.getTime() / DAY_MS);
  const days = finishDay - firstDay;
  if (days < -1) return null;
  return readSeconds / Math.max(1, days);
}

/** The reader's median intensity; null under 5 timed, finished books. */
export function usualIntensity(rows: ReadingRow[]): number | null {
  const intensities: number[] = [];
  for (const row of rows) {
    const intensity = readIntensity(row);
    if (intensity !== null) intensities.push(intensity);
  }
  if (intensities.length < MIN_PACE_BOOKS) return null;
  intensities.sort((a, b) => a - b);
  const middle = Math.floor(intensities.length / 2);
  if (intensities.length % 2 === 0) return (intensities[middle - 1] + intensities[middle]) / 2;
  return intensities[middle];
}

export function isFastRead(row: ReadingRow, usual: number | null): boolean {
  if (usual === null) return false;
  const intensity = readIntensity(row);
  return intensity !== null && intensity >= usual * FAST_PACE_FACTOR;
}

export function signalVerdict(verdict: number, row: ReadingRow, usual: number | null): number {
  if (verdict <= 0) return verdict;
  const rereadVerdict = (row.completedReads ?? 0) >= 2 ? Math.max(verdict, REREAD_VERDICT_FLOOR) : verdict;
  const paceLift = isFastRead(row, usual) ? FAST_PACE_LIFT : 0;
  return Math.min(1, rereadVerdict + paceLift);
}
