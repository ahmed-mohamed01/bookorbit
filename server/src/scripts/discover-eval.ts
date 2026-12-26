import type { DiscoverLane } from '@bookorbit/types';

import { readingGroups, type ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import { authorToken, sameWork, seriesToken, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import { normalizeDiscoverAsin, type DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';

const DAY_MS = 24 * 60 * 60 * 1000;
export const FOLD_DAYS = 90;
export const TUNING_FOLDS = [270, 180] as const;
/** Run once, after tuning, so the result is not fitted to it. */
export const NEWEST_FOLD = 90;
export const RECALL_DEPTH = 60;
export const HITS_DEPTH = 20;
const STALLED_DAYS = 60;
const MIN_RECALL = 0.25;
const MIN_RECALL_GAIN = 0.05;

const daysBefore = (date: Date, days: number) => new Date(date.getTime() - days * DAY_MS);
const earliest = (...dates: (Date | null)[]) => dates.reduce((first, date) => (date && (!first || date < first) ? date : first), null);

/** One row as it stood at the cut, or null when the reader had not touched the book by then. */
function rowAt(row: ReadingRow, cut: Date): ReadingRow | null {
  const before = (date: Date | null) => (date && date <= cut ? date : null);
  const ratedAt = before(row.ratedAt);
  const rating = ratedAt ? row.rating : null;
  const past = {
    ...row,
    rating,
    ratedAt,
    startedAt: before(row.startedAt),
    finishedAt: before(row.finishedAt),
    statusChangedAt: before(row.statusChangedAt),
    firstSessionAt: before(row.firstSessionAt),
    lastSessionAt: before(row.lastSessionAt) ?? before(row.firstSessionAt),
  };
  const touched = past.startedAt ?? past.finishedAt ?? past.firstSessionAt;
  const open: ReadingRow | null = touched ? { ...past, status: 'reading', finishedAt: null } : rating === null ? null : { ...past, status: 'unread' };

  switch (row.status) {
    case 'unread':
    case 'want_to_read':
      return rating === null ? null : past;
    case 'read':
      // Without a finish date, the last change to the status is the latest it can have been finished.
      return past.finishedAt || (!row.finishedAt && past.statusChangedAt) ? past : open;
    case 'rereading':
      if (row.statusChangedAt && !past.statusChangedAt) return past.finishedAt ? { ...past, status: 'read' } : open;
      return past.startedAt || past.statusChangedAt ? past : open;
    case 'skimmed':
    case 'abandoned':
      return past.finishedAt || past.statusChangedAt ? past : open;
    default:
      return touched || past.statusChangedAt ? past : open;
  }
}

/** The reading as it stood at the cut. Dates come from the rows, so a wrong import date puts a book on the wrong side. */
export function historyAt(rows: ReadingRow[], cut: Date): ReadingRow[] {
  return rows.flatMap((row) => rowAt(row, cut) ?? []);
}

export interface EvalTarget extends WorkRef {
  seriesName: string | null;
  audibleIds: string[];
  finishedAt: Date;
}

type SeriesRef = { token: string; authors: string[] };

function seriesRef({ seriesName, authors }: Pick<ReadingRow, 'seriesName' | 'authors'>): SeriesRef | null {
  const token = seriesToken(seriesName ?? '');
  return token ? { token, authors: authors.map(authorToken).filter(Boolean) } : null;
}

const sameSeries = (a: SeriesRef, b: SeriesRef) => a.token === b.token && a.authors.some((author) => b.authors.includes(author));

/** The new starts finished after the cut: a book on its own, or the first read of a series not touched before it. */
export function newStarts(rows: ReadingRow[], cut: Date, days = FOLD_DAYS): EvalTarget[] {
  const end = new Date(cut.getTime() + days * DAY_MS);
  const known = new Set(historyAt(rows, cut).map(({ bookId }) => bookId));
  const seen = rows.filter((row) => known.has(row.bookId)).flatMap((row) => seriesRef(row) ?? []);

  const editions = new Map<number, ReadingRow[]>();
  for (const [index, group] of readingGroups(rows).entries()) editions.set(group, [...(editions.get(group) ?? []), rows[index]]);

  const finished = [...editions.values()].flatMap((group) => {
    if (group.some(({ bookId }) => known.has(bookId))) return [];
    const read = group.filter(
      ({ status, finishedAt }) => (status === 'read' || status === 'rereading') && finishedAt && finishedAt > cut && finishedAt <= end,
    );
    const finishedAt = earliest(...read.map((row) => row.finishedAt));
    if (!finishedAt) return [];
    const first = read.find((row) => row.finishedAt!.getTime() === finishedAt.getTime())!;
    const audibleIds = group.flatMap(({ audibleId }) => normalizeDiscoverAsin(audibleId) ?? []);
    return [{ first, finishedAt, audibleIds, series: group.map(seriesRef).find((series) => series) ?? null }];
  });

  // Imported books can share one finish date, and then the series number says which came first.
  const number = ({ first }: (typeof finished)[number]) => Number.parseFloat(first.seriesIndex ?? '') || 0;
  finished.sort((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime() || number(a) - number(b) || a.first.bookId - b.first.bookId);
  return finished.flatMap(({ first: { title, authors, seriesName }, finishedAt, audibleIds, series }) => {
    if (series && seen.some((entry) => sameSeries(entry, series))) return [];
    if (series) seen.push(series);
    return [{ title, authors, seriesName, audibleIds, finishedAt }];
  });
}

type SuggestedWork = WorkRef & { asin?: string | null; series: Pick<DiscoverTitle['series'][number], 'name'>[] };

/** A series counts as found by any of its books: Discover offers the first, while the reader may have owned a later one. */
export function isTarget(target: EvalTarget, title: SuggestedWork): boolean {
  if ((title.asin && target.audibleIds.includes(title.asin)) || sameWork(target, title)) return true;
  const started = seriesRef(target);
  return (
    !!started &&
    title.series.some(({ name }) => {
      const offered = seriesRef({ seriesName: name, authors: title.authors });
      return !!offered && sameSeries(started, offered);
    })
  );
}

export interface RankedTitle {
  title: DiscoverTitle;
  lane: DiscoverLane | null;
}

export interface MethodResult {
  /** Each target's place from 1, or null when it is not ranked at all. */
  ranks: (number | null)[];
  /** Whether any list the method read holds the target, which is the most it could have found. */
  listed: boolean[];
  lanes: Map<DiscoverLane | 'unknown', number>;
}

/** Takes the picks best first, before any cap on authors, series or row length. */
export function measure(targets: EvalTarget[], ranked: RankedTitle[], suggestions: SuggestedWork[]): MethodResult {
  const lanes = new Map<DiscoverLane | 'unknown', number>();
  for (const { lane } of ranked.slice(0, RECALL_DEPTH)) lanes.set(lane ?? 'unknown', (lanes.get(lane ?? 'unknown') ?? 0) + 1);
  const ranks = targets.map((target) => ranked.findIndex(({ title }) => isTarget(target, title)) + 1 || null);
  const listed = targets.map((target, index) => ranks[index] !== null || suggestions.some((title) => isTarget(target, title)));
  return { ranks, listed, lanes };
}

export interface Totals {
  targets: number;
  listed: number;
  top60: number;
  top20: number;
}

export function totals(results: MethodResult[]): Totals {
  const ranks = results.flatMap((result) => result.ranks);
  const within = (depth: number) => ranks.filter((rank) => rank !== null && rank <= depth).length;
  return {
    targets: ranks.length,
    listed: results.flatMap((result) => result.listed).filter(Boolean).length,
    top60: within(RECALL_DEPTH),
    top20: within(HITS_DEPTH),
  };
}

export const recall = ({ top60, targets }: Totals) => (targets ? top60 / targets : 0);

export interface FoldResult {
  daysAgo: number;
  current: MethodResult;
  baseline: MethodResult;
  /** Titles of works the reader already knew that still came out as picks. */
  knownPicks: string[];
  /** Series with more than one book in For you. */
  repeatedSeries: string[];
}

export interface Mark {
  name: string;
  passed: boolean;
  detail: string;
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

export function marks(folds: FoldResult[]): Mark[] {
  const current = totals(folds.map((fold) => fold.current));
  const baseline = totals(folds.map((fold) => fold.baseline));
  const [now, before] = [recall(current), recall(baseline)];
  // Counted in books, because 0.3 - 0.25 falls just short of 0.05 in floating point.
  const gained = current.targets > 0 && current.top60 - baseline.top60 >= MIN_RECALL_GAIN * current.targets;
  const worse = folds.filter((fold) => totals([fold.current]).top60 < totals([fold.baseline]).top60 - 1);
  const known = folds.flatMap((fold) => fold.knownPicks);
  const repeated = folds.flatMap((fold) => fold.repeatedSeries);
  return [
    { name: 'Pooled recall@60 is at least 25%', passed: current.targets > 0 && now >= MIN_RECALL, detail: percent(now) },
    { name: 'At least 5 points above the ranking it replaces', passed: gained, detail: `${percent(now)} against ${percent(before)}` },
    {
      name: 'No fold more than one hit worse',
      passed: worse.length === 0,
      detail: worse.length ? `worse at ${worse.map(({ daysAgo }) => `${daysAgo} days`).join(', ')}` : 'none',
    },
    { name: 'No known book among the picks', passed: known.length === 0, detail: known.join('; ') || 'none' },
    { name: 'No series twice in For you', passed: repeated.length === 0, detail: repeated.join('; ') || 'none' },
  ];
}

/** The most targets that share one finish day, a sign that an import made the date up. */
export function largestSharedDay(targets: EvalTarget[]): { day: string; count: number } | null {
  const days = new Map<string, number>();
  for (const { finishedAt } of targets) {
    const day = finishedAt.toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  return [...days].reduce<{ day: string; count: number } | null>((most, [day, count]) => (!most || count > most.count ? { day, count } : most), null);
}

export interface StalledBook {
  title: string;
  lastActiveAt: Date | null;
}

/** Open books without a reading session for 60 days, oldest first. One started since then is not stalled yet. */
export function stalledBooks(rows: ReadingRow[], now: Date): StalledBook[] {
  const since = daysBefore(now, STALLED_DAYS);
  return rows
    .filter(({ status }) => status === 'reading' || status === 'on_hold')
    .map(({ title, startedAt, lastSessionAt }) => ({
      title,
      lastActiveAt: startedAt && lastSessionAt && startedAt > lastSessionAt ? startedAt : (lastSessionAt ?? startedAt),
    }))
    .filter(({ lastActiveAt }) => !lastActiveAt || lastActiveAt < since)
    .sort((a, b) => (a.lastActiveAt?.getTime() ?? 0) - (b.lastActiveAt?.getTime() ?? 0) || a.title.localeCompare(b.title, 'en'));
}

export function foldCut(now: Date, daysAgo: number): Date {
  return daysBefore(now, daysAgo);
}
