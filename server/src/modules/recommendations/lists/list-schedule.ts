import { GOODREADS_CHOICE_FIRST_YEAR, LIST_DAY_MS, NPR_FIRST_YEAR, PAST_LIST_INTERVAL_MS } from './list.config';

function years(first: number, last: number): number[] {
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => last - index);
}

/** Every year to keep, newest first, so the refresh claim reaches recent years before old ones. */
export function listYears(now: Date): { npr: number[]; choice: number[] } {
  const year = now.getUTCFullYear();
  return { npr: years(NPR_FIRST_YEAR, year), choice: years(GOODREADS_CHOICE_FIRST_YEAR, year) };
}

/** The current year is asked for often around its November release; past years hardly change. */
export function listInterval(year: number, now: Date): number {
  if (year < now.getUTCFullYear()) return PAST_LIST_INTERVAL_MS;
  const month = now.getUTCMonth();
  return (month >= 10 || month === 0 ? 7 : 30) * LIST_DAY_MS;
}

export const BOOK_CLUB_INTERVAL_MS = 7 * LIST_DAY_MS;
