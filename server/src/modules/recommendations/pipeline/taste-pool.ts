import { DAY_MS, KEPT_GOING_SERIES_BOOKS, SEED_WEIGHTS } from '../discover.constants';
import { allowsReadingEvidence, enjoymentWeight, READING_ACTIVE_DAYS, READING_HALF_LIFE_DAYS, READING_MIN_PROGRESS, unitKey } from './anchors';
import type { DismissedWork } from './dismissed-work';
import type { LikedWork } from './liked-work';
import { signalVerdict, usualIntensity } from './reader-signals';
import type { ReadingRow } from './seed-selection';
import { isFinished, opinionWeight, recency } from './seed-weight';
import type { WorkRef } from './work-identity';

export const MAX_POOL = 200;
export const MAX_POOL_DISLIKES = 50;
/**
 * A rating says what the reader thinks now, whenever they read the book: it fades from the day it was given, slowly
 * and never below RATED_LEAST, so rating an old favourite brings it back.
 */
const RATED_HALF_LIFE_DAYS = 3 * 365;
const RATED_LEAST = 0.6;
/** An unrated finish says less, and recent reads are often time filler: it counts at most this much and fades fast. */
const UNRATED_SCALE = 0.4;
const UNRATED_HALF_LIFE_DAYS = 120;
const READING_VERDICT = 0.3;
const READING_WEIGHT = 0.2;
const LIKED_VERDICT = 0.8;
const LIKED_HALF_LIFE_DAYS = 365;
/** "Not interested" on a Discover pick: the reader turned it down, which counts like an abandoned book. */
export const DISMISSED_VERDICT = -0.8;
/** Marked abandoned: only the explicit mark counts, never a long pause, since readers leave books and come back. */
export const ABANDONED_VERDICT = -0.8;
const DISMISSED_WEIGHT = 0.8;

/** One book or series on the reader's shelf, and what it says about their taste. */
export interface PoolMember extends WorkRef {
  seriesName: string | null;
  audibleId: string | null;
  /** -1 disliked to +1 loved, before fading. */
  verdict: number;
  /** 0 to 1: how much the verdict counts now, faded by age. */
  weight: number;
}

interface Scored extends PoolMember {
  at: number;
  /** The reader rated it, by stars or CAWPILE, rather than only finishing it. */
  rated: boolean;
  finished: boolean;
}

/** Like the anchors, a book being read counts only while the reader is still at it. */
function readingWeight(row: ReadingRow, now: Date): number {
  const at = row.lastSessionAt ?? row.statusChangedAt;
  if (!at || now.getTime() - at.getTime() > READING_ACTIVE_DAYS * DAY_MS) return 0;
  return READING_WEIGHT * recency(at, now, READING_HALF_LIFE_DAYS, 0);
}

function weightOf(row: ReadingRow, rated: boolean, now: Date): number {
  if (rated) return recency(row.ratedAt ?? row.finishedAt ?? row.statusChangedAt, now, RATED_HALF_LIFE_DAYS, RATED_LEAST);
  return UNRATED_SCALE * recency(row.finishedAt ?? row.statusChangedAt, now, UNRATED_HALF_LIFE_DAYS, 0);
}

export function verdictOf(row: ReadingRow): number | null {
  if (row.status === 'abandoned') return ABANDONED_VERDICT;
  if (row.status === 'reading' || (row.status === 'rereading' && !row.finishedAt)) return null;
  if (row.enjoyment != null) return enjoymentWeight(row.enjoyment);
  const opinion = opinionWeight({ statuses: new Set([row.status]), rating: row.rating, seriesFinished: 1 });
  if (opinion !== null && opinion !== 0) return Math.max(-1, Math.min(1, opinion / SEED_WEIGHTS.ratedFive));
  return null;
}

/**
 * What a book or series says about the reader's taste. What the reader rated decides when there is any; otherwise a
 * series read three books deep counts as a strong like, which a plain finish would understate.
 */
function unitVerdict(books: Scored[]): number {
  const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;
  const rated = books.filter(({ rated }) => rated);
  if (rated.length) return mean(rated.map(({ verdict }) => verdict));
  const verdict = mean(books.map(({ verdict }) => verdict));
  const finished = books.filter(({ finished }) => finished).length;
  return finished >= KEPT_GOING_SERIES_BOOKS ? Math.max(verdict, SEED_WEIGHTS.keptGoing / SEED_WEIGHTS.ratedFive) : verdict;
}

/**
 * Every book the reader has an opinion of, one per series, so Discover can judge a pick against all of them rather
 * than the one book that suggested it. A series keeps its newest book that agrees with the series verdict, so twelve
 * books of one series count as one voice.
 */
export function selectPool(
  rows: ReadingRow[],
  liked: LikedWork[],
  now: Date,
  dismissed: (DismissedWork & { createdAt?: Date | null })[] = [],
  { includeReading = true, readerSignals = false } = {},
): PoolMember[] {
  const usual = readerSignals ? usualIntensity(rows) : null;
  const scored: Scored[] = [];
  for (const row of rows) {
    let verdict = verdictOf(row);
    const reading =
      verdict === null &&
      includeReading &&
      (row.status === 'reading' || row.status === 'rereading') &&
      (row.progress ?? 0) > READING_MIN_PROGRESS &&
      allowsReadingEvidence(row);
    if (reading) verdict = READING_VERDICT;
    if (verdict === null) continue;
    if (readerSignals && !reading) verdict = signalVerdict(verdict, row, usual);
    const at = row.finishedAt ?? row.ratedAt ?? row.lastSessionAt ?? row.statusChangedAt;
    const rated = !reading && (row.rating !== null || row.enjoyment != null || row.status === 'abandoned');
    const weight = reading ? readingWeight(row, now) : weightOf(row, rated, now);
    if (reading && weight === 0) continue;
    scored.push({
      title: row.title,
      authors: row.authors,
      seriesName: row.seriesName,
      audibleId: row.audibleId,
      verdict,
      weight,
      at: at?.getTime() ?? 0,
      rated,
      finished: isFinished(new Set([row.status])),
    });
  }
  for (const like of liked) {
    scored.push({
      title: like.title,
      authors: like.authors,
      seriesName: like.seriesName,
      audibleId: like.audibleId,
      verdict: LIKED_VERDICT,
      weight: recency(like.createdAt, now, LIKED_HALF_LIFE_DAYS, RATED_LEAST),
      at: like.createdAt.getTime(),
      rated: true,
      finished: false,
    });
  }
  for (const dismissal of dismissed) {
    scored.push({
      title: dismissal.title,
      authors: dismissal.authors,
      seriesName: dismissal.seriesName ?? null,
      audibleId: null,
      verdict: DISMISSED_VERDICT,
      weight: DISMISSED_WEIGHT * recency(dismissal.createdAt ?? null, now, RATED_HALF_LIFE_DAYS, RATED_LEAST),
      at: dismissal.createdAt?.getTime() ?? 0,
      // One turned-down volume is not the verdict on a series the reader kept finishing.
      rated: false,
      finished: false,
    });
  }
  const units = new Map<string, Scored[]>();
  for (const member of scored) units.set(unitKey(member), [...(units.get(unitKey(member)) ?? []), member]);
  const members = [...units.values()].map((books): PoolMember => {
    const verdict = unitVerdict(books);
    const agreeing = books.filter((book) => Math.sign(book.verdict) === Math.sign(verdict));
    const newest = (agreeing.length ? agreeing : books).reduce((best, book) => (book.at > best.at ? book : best));
    const { at, rated, finished, ...member } = { ...newest, verdict, weight: Math.max(...books.map(({ weight }) => weight)) };
    void at;
    void rated;
    void finished;
    return member;
  });
  const ranked = members
    .filter(({ verdict, weight }) => verdict !== 0 && weight > 0)
    .sort((a, b) => Math.abs(b.verdict) * b.weight - Math.abs(a.verdict) * a.weight);
  // "Not interested" is on every book, so dislikes could otherwise fill the pool and crowd out what the reader likes.
  let dislikes = 0;
  return ranked.filter(({ verdict }) => verdict > 0 || dislikes++ < MAX_POOL_DISLIKES).slice(0, MAX_POOL);
}
