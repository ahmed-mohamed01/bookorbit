import { DAY_MS } from '../discover.constants';

const FAILURES_IN_A_ROW = 3;
const BOOKS_FOR_BAD_DAY = 3;
const BAD_DAYS_TO_FAILING = 3;
const COOLDOWNS = [120_000, 300_000, 600_000, 1_800_000, 3_600_000];

export interface SiteState {
  pausedUntil: number;
  pageAt?: number;
  pauses: number;
  cooldownUntil?: number;
  cooldownLevel?: number;
  failures?: number;
  /** The books of the failed pages in a row. */
  failed?: string[];
  unreadable?: number;
  badDays?: number;
  /** When it first failed after its last answer. */
  failingSince?: number;
  /** When the site last gave a page, or said there is none. */
  answeredAt?: number;
  lastBadDay?: string;
  day?: string;
  /** The site gave a page, or said there is none. */
  dayAnswered?: boolean;
  /** Up to three books whose page the site answered with an error or something unreadable that day. */
  dayFailed?: string[];
}

/** The site has answered with nothing but failures for days: it is asked once an hour until it gives a normal answer. */
export function isFailing({ badDays }: SiteState): boolean {
  return (badDays ?? 0) >= BAD_DAYS_TO_FAILING;
}

/** The site is asked for one page an hour: its days are bad, or its rests are at their longest. */
export function isHourly(state: SiteState): boolean {
  return isFailing(state) || state.cooldownLevel === COOLDOWNS.length - 1;
}

/** False for a repeat of one book while others can be asked: that says more about the book than about the site. */
export function countFailure(state: SiteState, key: string, unreadable: boolean, othersReady: boolean, failedBefore: boolean): boolean {
  if (isHourly(state)) return true;
  // A book that failed on an earlier day says nothing new, unless the site is in doubt already.
  if (failedBefore && !state.cooldownLevel && !state.badDays) return false;
  const failed = state.failed ?? [];
  if (othersReady && failed.includes(key)) return false;
  state.failed = [...failed, key].slice(-10);
  state.failures = unreadable ? 0 : (state.failures ?? 0) + 1;
  state.unreadable = unreadable ? (state.unreadable ?? 0) + 1 : 0;
  return !!state.cooldownLevel || Math.max(state.failures, state.unreadable) >= FAILURES_IN_A_ROW;
}

/** A book that failed on an earlier day counts only after a bad day, not while the site merely cools. */
export function failedToday(state: SiteState, key: string, failedBefore: boolean, now: number): void {
  if (failedBefore && !state.badDays) return;
  // Earlier versions saved only the last bad day.
  state.failingSince ??= isFailing(state) ? Date.parse(state.lastBadDay!) : now;
  const failed = state.dayFailed ?? [];
  if (failed.length < BOOKS_FOR_BAD_DAY && !failed.includes(key)) state.dayFailed = [...failed, key];
}

export function cooldown(state: SiteState, now: number, retryAfterSeconds?: number): number {
  const level = isFailing(state) ? COOLDOWNS.length - 1 : (state.cooldownLevel ?? 0);
  const delay = Math.max(COOLDOWNS[level], Math.min((retryAfterSeconds || 0) * 1000, DAY_MS));
  state.cooldownLevel = Math.min(level + 1, COOLDOWNS.length - 1);
  return (state.cooldownUntil = now + delay);
}

export function recordDay(state: SiteState, day: string): boolean {
  if (state.day === day) return false;
  if ((state.dayFailed?.length ?? 0) >= BOOKS_FOR_BAD_DAY && !state.dayAnswered && state.lastBadDay !== state.day) {
    state.badDays = (state.badDays ?? 0) + 1;
    state.lastBadDay = state.day;
  }
  state.day = day;
  state.dayAnswered = false;
  state.dayFailed = [];
  state.failed = [];
  return true;
}

export function normalPage(state: SiteState, readable: boolean, now: number): void {
  state.answeredAt = now;
  if (state.cooldownLevel || state.cooldownUntil) {
    state.cooldownLevel = 0;
    state.cooldownUntil = 0;
  }
  if (state.failures) state.failures = 0;
  if (state.failed?.length) state.failed = [];
  if (state.unreadable) state.unreadable = 0;
  state.dayAnswered = true;
  if (state.badDays) state.badDays = 0;
  delete state.failingSince;
  if (readable) {
    state.pauses = 0;
    state.pausedUntil = 0;
  }
}
