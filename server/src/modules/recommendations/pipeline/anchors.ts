import type { ReadStatus } from '@bookorbit/types';

import type { LikedWork } from './liked-work';
import type { ReadingRow } from './seed-selection';
import { opinionWeight, recency } from './seed-weight';
import { authorToken, seriesToken, workKey, type WorkRef } from './work-identity';

export const MAX_ANCHORS = 12;
/** A book being read counts once it is past this share, so one tried and dropped never steers picks. */
export const READING_MIN_PROGRESS = 10;
const READING_STRONG_PROGRESS = 50;
export const READING_ACTIVE_DAYS = 30;
export const READING_HALF_LIFE_DAYS = 21;
const ANCHOR_HALF_LIFE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
/** One chapter of a serial, such as "ONE PIECE Ch. 1189": nobody recommends books like a chapter, and asking costs reads. */
export const SINGLE_CHAPTER = /\bch(?:apter|\.)\s*\d+/i;
const READING_STATUSES = new Set<ReadStatus>(['reading', 'rereading']);

export interface AnchorWork extends WorkRef {
  seriesName: string | null;
  audibleId: string | null;
  /** Signed, already faded by age: what this book says about the reader's taste now. */
  weight: number;
  readingNow: boolean;
  activityAt: number;
}

interface Scored extends AnchorWork {
  at: number;
}

/** CAWPILE Enjoyment speaks to whether the reader liked the book better than stars do, when the reader used it. */
export function enjoymentWeight(enjoyment: number): number {
  return Math.max(-1, Math.min(1, (enjoyment - 5.5) / 4.5));
}

export function allowsReadingEvidence({ rating, enjoyment }: ReadingRow): boolean {
  return (rating === null || rating >= 3) && (enjoyment == null || enjoymentWeight(enjoyment) >= 0);
}

function fromRow(row: ReadingRow, now: Date): Scored | null {
  const base = { title: row.title, authors: row.authors, seriesName: row.seriesName, audibleId: row.audibleId };
  const progress = row.progress ?? 0;
  const lastSession = row.lastSessionAt?.getTime() ?? 0;
  if (READING_STATUSES.has(row.status) && progress > READING_MIN_PROGRESS && now.getTime() - lastSession <= READING_ACTIVE_DAYS * DAY_MS) {
    if (!allowsReadingEvidence(row)) return null;
    const weight = progress > READING_STRONG_PROGRESS ? 1.2 : 1;
    return {
      ...base,
      weight: weight * recency(row.lastSessionAt, now, READING_HALF_LIFE_DAYS, 0),
      readingNow: true,
      at: lastSession,
      activityAt: lastSession,
    };
  }
  if (row.status === 'on_hold' || (row.status === 'rereading' && !row.finishedAt)) return null;
  const opinion =
    row.enjoyment !== null && row.enjoyment !== undefined && row.status !== 'reading'
      ? enjoymentWeight(row.enjoyment)
      : opinionWeight({ statuses: new Set([row.status]), rating: row.rating, seriesFinished: 1 });
  if (opinion === null || opinion === 0) return null;
  const at = row.finishedAt ?? row.ratedAt ?? row.statusChangedAt;
  return {
    ...base,
    weight: opinion * recency(at, now, ANCHOR_HALF_LIFE_DAYS, 0),
    readingNow: false,
    at: at?.getTime() ?? 0,
    activityAt: Math.max(at?.getTime() ?? 0, row.ratedAt?.getTime() ?? 0),
  };
}

export function unitKey(work: WorkRef & { seriesName: string | null }): string {
  const series = seriesToken(work.seriesName ?? '');
  const author = authorToken(work.authors[0] ?? '');
  return series ? `series:${series}:${author}` : `work:${workKey(work)}`;
}

/**
 * The reader's taste now, as up to MAX_ANCHORS books: books being read past a tenth, finishes and ratings, and likes,
 * each faded by age. A series keeps one anchor, its newest book; a book being read always makes the list.
 */
export function selectAnchors(rows: ReadingRow[], liked: LikedWork[], now: Date): AnchorWork[] {
  const scored: Scored[] = [
    ...rows.flatMap((row) => fromRow(row, now) ?? []),
    ...liked.map((like) => ({
      title: like.title,
      authors: like.authors,
      seriesName: like.seriesName,
      audibleId: like.audibleId,
      weight: recency(like.createdAt, now, ANCHOR_HALF_LIFE_DAYS, 0),
      readingNow: false,
      at: like.createdAt.getTime(),
      activityAt: like.createdAt.getTime(),
    })),
  ];
  const byUnit = new Map<string, Scored>();
  for (const anchor of scored) {
    if (Math.abs(anchor.weight) < 0.01 || SINGLE_CHAPTER.test(anchor.title)) continue;
    const key = unitKey(anchor);
    const kept = byUnit.get(key);
    if (!kept || Number(anchor.readingNow) > Number(kept.readingNow) || (anchor.readingNow === kept.readingNow && anchor.at > kept.at)) {
      byUnit.set(key, anchor);
    }
  }
  const all = [...byUnit.values()];
  const reading = all.filter(({ readingNow }) => readingNow).sort((a, b) => b.weight - a.weight);
  const rest = all.filter(({ readingNow }) => !readingNow).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || b.at - a.at);
  return [...reading, ...rest].slice(0, Math.max(MAX_ANCHORS, reading.length)).map((anchor): AnchorWork => {
    const { at, ...rest } = anchor;
    void at;
    return rest;
  });
}
