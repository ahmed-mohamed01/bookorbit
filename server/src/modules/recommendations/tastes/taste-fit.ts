import { differentKinds, likeness, type BookPoint, type LikenessScale } from './book-match';
import { sameSeries, type SeriesRef } from './taste-books';
import {
  AGAINST_FROM,
  AGAINST_OVER_FIT,
  AGAINST_SHARE,
  FIT_FLOOR,
  FIT_FLOOR_ALONE,
  FIT_MARGIN,
  PULL_FROM,
  PULL_OVER,
  PULL_STEP,
} from './taste-constants';
import { lowerQuartile, nearnessOf } from './taste-groups';
import { onShelfOf, type Shelves } from './taste-shelves';

export interface FitBook extends SeriesRef {
  key: string;
  point: BookPoint;
  shelves: Shelves;
  /** The reader's own rating, out of ten. */
  rating?: number | null;
}

/**
 * How near a book is to a taste's core, or null when it is not known well enough, is of another kind, is on another shelf,
 * or is of the same series as all of it. A book of unknown shelf may be in the taste, further down.
 */
export function fitTo(taste: readonly FitBook[], book: FitBook, scale: LikenessScale): number | null {
  const shelf = onShelfOf(taste, book.shelves);
  if (shelf === 'off') return null;
  const fit = nearTo(taste, book, scale);
  return fit === null || shelf === 'on' ? fit : fit + FIT_MARGIN;
}

function nearTo(taste: readonly FitBook[], book: FitBook, scale: LikenessScale): number | null {
  if (book.point.known === 'blurb') return null;
  // A taste can hold a book of another kind, which must not keep out all that is like the rest.
  const alike = taste.filter(({ point }) => !differentKinds(point, book.point));
  if (taste.length - alike.length > alike.filter(({ point }) => point.kind).length) return null;
  return nearnessOf(
    alike
      .filter((other) => other.key !== book.key && !sameSeries(other, book))
      .map((other) => likeness(other.point, book.point, scale).total)
      .filter((total) => total !== null),
  );
}

/** The fit without what an unknown shelf took off it. */
export function unlowered(taste: readonly FitBook[], book: FitBook, fit: number): number {
  return onShelfOf(taste, book.shelves) === 'unknown' ? fit - FIT_MARGIN : fit;
}

/** What the best loved books of a taste add to the fit of a book nearer to them than to the rest. Never below zero. */
export function pullOf(taste: readonly FitBook[], book: FitBook, fit: number, scale: LikenessScale): number {
  // What an unknown shelf took off the fit must not come back as pull.
  const usual = unlowered(taste, book, fit);
  let pull = 0;
  for (const other of taste) {
    const share = (other.rating ?? 0) < PULL_FROM ? 0 : PULL_STEP * (other.rating! - PULL_OVER);
    if (!share || other.key === book.key || sameSeries(other, book) || differentKinds(other.point, book.point)) continue;
    pull = Math.max(pull, share * ((likeness(other.point, book.point, scale).total ?? usual) - usual));
  }
  return pull;
}

/** The least fit that puts a book in this taste: somewhat under what most of its own books reach. */
export function passMark(taste: readonly FitBook[], scale: LikenessScale): number {
  if (taste.length < 2) return FIT_FLOOR_ALONE + FIT_MARGIN;
  // Its own books are in it whatever their shelf.
  const own = taste.map((book) => nearTo(taste, book, scale)).filter((fit) => fit !== null);
  return Math.max(FIT_FLOOR, lowerQuartile(own) ?? FIT_FLOOR) + FIT_MARGIN;
}

export function passes(taste: readonly FitBook[], book: FitBook, scale: LikenessScale): boolean {
  const fit = fitTo(taste, book, scale);
  return fit !== null && fit >= passMark(taste, scale);
}

/** How alike a book is to the disliked one nearest to it, or 0 when it is like none. */
export function nearestDisliked(book: FitBook, disliked: readonly FitBook[], scale: LikenessScale): number {
  return Math.max(0, ...disliked.map((other) => likeness(other.point, book.point, scale).total ?? 0));
}

/**
 * What a book loses in a taste for being like one the reader disliked: only as far as it is clearly more like that one than
 * like the taste. All books of a close taste are alike, so one disliked book there would else lower every one of them.
 */
export function against(nearest: number, fit: number): number {
  return AGAINST_SHARE * Math.max(0, nearest - Math.max(AGAINST_FROM, fit + AGAINST_OVER_FIT));
}
