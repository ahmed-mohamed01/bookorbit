import type {
  MonitoredAudioProgram,
  MonitoredDatePrecision,
  MonitoredFormat,
  MonitoredReleasePattern,
  MonitoredReleasePatternClass,
  MonitoredWorkFlag,
  MonitoredWorkKind,
} from '@bookorbit/types';

import { releaseDateRange } from '../release-window';
import type { AmazonEvidence, HardcoverEvidence, ProbeDecision } from './release-probe.types';

export const SAME_DAY_GAP_DAYS = 7;
export const SERIES_HISTORY_PAIRS = 6;
export const AUTHOR_HISTORY_PAIRS = 10;
export const MIN_HISTORY_PAIRS = 3;
export const HISTORY_YEARS = 6;
export const DAY_PRECISION_WINDOW_DAYS = 14;
export const STALE_PRINT_DAYS = 30;

const DAY_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EXCLUDED_FLAGS: readonly MonitoredWorkFlag[] = ['foreign_language', 'placeholder'];

type PairClass = Extract<MonitoredReleasePatternClass, 'same_day' | 'ebook_first' | 'audio_first'>;

/** One catalog work of a monitor that may count as a pair of both formats' dates. */
export interface ReleaseHistoryRow {
  workId: string;
  monitorAuthorId: string;
  title: string;
  seriesName: string | null;
  seriesIndex: string | null;
  ebookReleaseDate: string | null;
  audioReleaseDate: string | null;
  kind: MonitoredWorkKind | null;
  flags: MonitoredWorkFlag[];
}

/** One history basis reduced to a class; a null class means no class reached the share rule. */
export interface HistoryVerdict {
  class: PairClass | null;
  sample: number;
  share: number;
  medianGap: number | null;
  lowGap: number | null;
  highGap: number | null;
}

export interface ReleaseHistorySummary {
  series: HistoryVerdict | null;
  author: HistoryVerdict | null;
}

export interface ReleasePatternInput {
  decisions: Record<MonitoredFormat, ProbeDecision | null>;
  /** The catalog date of a format already in the library, which has no decision of its own. */
  ownedDates: Record<MonitoredFormat, string | null>;
  audioProgram: MonitoredAudioProgram | null;
  hardcover: HardcoverEvidence | null;
  amazon: AmazonEvidence | undefined;
  history: ReleaseHistorySummary;
  today: string;
}

export type ReleasePatterns = Record<MonitoredFormat, MonitoredReleasePattern>;

interface Expectation {
  date: string;
  precision: MonitoredDatePrecision;
  from: string;
  to: string;
}

function isDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && DAY_DATE.test(value);
}

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) / 86_400_000;
}

export function addDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * 86_400_000).toISOString().slice(0, 10);
}

/** Audio minus ebook, in days. */
function gapDays(ebook: string, audio: string): number {
  return dayNumber(audio) - dayNumber(ebook);
}

export function classOfGap(gap: number): PairClass {
  if (Math.abs(gap) <= SAME_DAY_GAP_DAYS) return 'same_day';
  return gap > 0 ? 'ebook_first' : 'audio_first';
}

function nearestRank(sorted: number[], percentile: number): number {
  return sorted[Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)];
}

function verdictOf(gaps: number[]): HistoryVerdict {
  const counts = new Map<PairClass, number[]>();
  for (const gap of gaps) {
    const pairClass = classOfGap(gap);
    counts.set(pairClass, [...(counts.get(pairClass) ?? []), gap]);
  }
  const [winner, winning] = [...counts].sort((left, right) => right[1].length - left[1].length)[0];
  if (winning.length * 3 < gaps.length * 2) {
    return { class: null, sample: gaps.length, share: winning.length, medianGap: null, lowGap: null, highGap: null };
  }
  const sorted = [...winning].sort((left, right) => left - right);
  return {
    class: winner,
    sample: gaps.length,
    share: winning.length,
    medianGap: nearestRank(sorted, 50),
    lowGap: nearestRank(sorted, 25),
    highGap: nearestRank(sorted, 75),
  };
}

function dedupeKey(row: ReleaseHistoryRow): string {
  return row.seriesName && row.seriesIndex ? `s:${row.seriesName.toLowerCase()}#${row.seriesIndex}` : `t:${row.title.toLowerCase()}`;
}

function leadDate(row: ReleaseHistoryRow): string {
  return row.ebookReleaseDate! < row.audioReleaseDate! ? row.ebookReleaseDate! : row.audioReleaseDate!;
}

/**
 * The series and author history of one work, read only from its own monitor so another owner's copy
 * of the same author never counts twice. Each pair is a work with both formats dated to the day.
 */
export function summarizeReleaseHistory(
  rows: readonly ReleaseHistoryRow[],
  target: { workId: string; monitorAuthorId: string; seriesName: string | null },
  today: string,
): ReleaseHistorySummary {
  const earliest = `${Number(today.slice(0, 4)) - HISTORY_YEARS}${today.slice(4)}`;
  const byKey = new Map<string, ReleaseHistoryRow>();
  for (const row of rows) {
    if (row.monitorAuthorId !== target.monitorAuthorId || row.workId === target.workId) continue;
    if (!isDay(row.ebookReleaseDate) || !isDay(row.audioReleaseDate)) continue;
    if (row.ebookReleaseDate > today || row.audioReleaseDate > today) continue;
    if (row.kind !== null || row.flags.some((flag) => EXCLUDED_FLAGS.includes(flag))) continue;
    if (leadDate(row) < earliest) continue;
    const key = dedupeKey(row);
    const kept = byKey.get(key);
    if (!kept || leadDate(row) > leadDate(kept) || (leadDate(row) === leadDate(kept) && row.workId < kept.workId)) byKey.set(key, row);
  }
  const pairs = [...byKey.values()].sort((left, right) => leadDate(right).localeCompare(leadDate(left)) || left.workId.localeCompare(right.workId));
  const gapsOf = (selected: ReleaseHistoryRow[]) => selected.map((row) => gapDays(row.ebookReleaseDate!, row.audioReleaseDate!));
  const seriesKey = target.seriesName?.toLowerCase() ?? null;
  const series = seriesKey ? pairs.filter((row) => row.seriesName?.toLowerCase() === seriesKey).slice(0, SERIES_HISTORY_PAIRS) : [];
  const author = pairs.slice(0, AUTHOR_HISTORY_PAIRS);
  return {
    series: series.length >= MIN_HISTORY_PAIRS ? verdictOf(gapsOf(series)) : null,
    author: author.length >= MIN_HISTORY_PAIRS ? verdictOf(gapsOf(author)) : null,
  };
}

function listedDate(input: ReleasePatternInput, format: MonitoredFormat): string | null {
  const decision = input.decisions[format];
  if (decision?.status === 'dated' && isDay(decision.releaseDate)) return decision.releaseDate;
  return isDay(input.ownedDates[format]) ? input.ownedDates[format] : null;
}

function isMissing(input: ReleasePatternInput, format: MonitoredFormat): boolean {
  return input.decisions[format] !== null && listedDate(input, format) === null;
}

function otherFormat(format: MonitoredFormat): MonitoredFormat {
  return format === 'ebook' ? 'audiobook' : 'ebook';
}

function pattern(
  patternClass: MonitoredReleasePatternClass,
  basis: MonitoredReleasePattern['basis'],
  counts: { sample: number; share: number } | null = null,
): MonitoredReleasePattern {
  return {
    class: patternClass,
    basis,
    sample: counts?.sample ?? null,
    share: counts?.share ?? null,
    expectedDate: null,
    expectedPrecision: null,
    expectedFrom: null,
    expectedTo: null,
  };
}

function patternsFor(base: MonitoredReleasePattern, expected: Partial<Record<MonitoredFormat, Expectation>> = {}): ReleasePatterns {
  const withExpectation = (format: MonitoredFormat): MonitoredReleasePattern => {
    const expectation = expected[format];
    return expectation
      ? {
          ...base,
          expectedDate: expectation.date,
          expectedPrecision: expectation.precision,
          expectedFrom: expectation.from,
          expectedTo: expectation.to,
        }
      : { ...base };
  };
  return { ebook: withExpectation('ebook'), audiobook: withExpectation('audiobook') };
}

function directionFits(patternClass: PairClass, missing: MonitoredFormat): boolean {
  if (patternClass === 'same_day') return true;
  return patternClass === 'ebook_first' ? missing === 'audiobook' : missing === 'ebook';
}

/** The missing format's guess: the listed date moved by the history's gaps, or held for a same-day pattern. */
function historyExpectation(verdict: HistoryVerdict, listed: string, missing: MonitoredFormat): Expectation {
  const shift = (gap: number) => addDays(listed, missing === 'audiobook' ? gap : -gap);
  const [from, to] = [shift(verdict.lowGap!), shift(verdict.highGap!)].sort();
  const date = verdict.class === 'same_day' ? listed : shift(verdict.medianGap!);
  const precision: MonitoredDatePrecision = dayNumber(to) - dayNumber(from) <= DAY_PRECISION_WINDOW_DAYS ? 'day' : 'month';
  return { date, precision, from, to };
}

function fromHistory(input: ReleasePatternInput, verdict: HistoryVerdict, basis: 'series' | 'author'): ReleasePatterns {
  const base = pattern(verdict.class!, basis, verdict);
  const missing = (['ebook', 'audiobook'] as const).filter((format) => isMissing(input, format));
  if (missing.length !== 1) return patternsFor(base);
  const listed = listedDate(input, otherFormat(missing[0]));
  if (!listed || !directionFits(verdict.class!, missing[0])) return patternsFor(base);
  return patternsFor(base, { [missing[0]]: historyExpectation(verdict, listed, missing[0]) });
}

function fromPrintEdition(input: ReleasePatternInput): ReleasePatterns | null {
  const physical = input.hardcover?.physical;
  if (!isMissing(input, 'ebook') || !physical?.date || input.hardcover!.ebook.count > 0) return null;
  const range = releaseDateRange(physical.date, physical.precision);
  if (!range) return null;
  const audio = listedDate(input, 'audiobook');
  // A print edition well before the audiobook is an older release, which says nothing about this ebook.
  if (audio && dayNumber(range.start) < dayNumber(audio) - SAME_DAY_GAP_DAYS) return null;
  // With no audio date to anchor it, a print date long past is a backlist edition, not this ebook's release.
  if (!audio && dayNumber(range.end) < dayNumber(input.today) - STALE_PRINT_DAYS) return null;
  const patternClass = audio && dayNumber(range.start) - dayNumber(audio) > SAME_DAY_GAP_DAYS ? 'audio_first' : 'same_day';
  return patternsFor(pattern(patternClass, 'print_edition'), {
    ebook: { date: physical.date, precision: physical.precision ?? 'day', from: range.start, to: range.end },
  });
}

function amazonListsEbook(amazon: AmazonEvidence | undefined): boolean {
  return amazon?.listing === 'found' && amazon.formats.ebook !== undefined;
}

/**
 * How the two formats of one work relate in time. It reads the decisions the probe already made and
 * never changes one: an expected date here is a guess for the cadence and the owner, nothing more.
 */
export function classifyReleasePattern(input: ReleasePatternInput): ReleasePatterns {
  const ebook = listedDate(input, 'ebook');
  const audio = listedDate(input, 'audiobook');
  if (ebook && audio) return patternsFor(pattern(classOfGap(gapDays(ebook, audio)), 'observed'));

  const printEdition = fromPrintEdition(input);
  if (printEdition) return printEdition;

  const original = input.audioProgram === 'audible_original' || input.hardcover?.audibleOriginal === true;
  if (original) {
    const noOtherEdition = (input.hardcover?.ebook.count ?? 0) === 0 && (input.hardcover?.physical.count ?? 0) === 0;
    if (isMissing(input, 'ebook') && noOtherEdition && !amazonListsEbook(input.amazon)) {
      return patternsFor(pattern('audio_only', 'audible_original'));
    }
    // An Audible exclusive says nothing about how its author's other books release.
    return patternsFor(pattern('unknown', 'none'));
  }

  const { series, author } = input.history;
  if (series?.class) return fromHistory(input, series, 'series');
  if (author?.class) return fromHistory(input, author, 'author');
  const mixed = series ?? author;
  return patternsFor(mixed ? pattern('unknown', 'mixed', mixed) : pattern('unknown', 'none'));
}
