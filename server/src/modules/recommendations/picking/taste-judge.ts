import { authorToken } from '../pipeline/work-identity';
import type { LikenessScale } from '../tastes/book-match';
import { against, fitTo, nearestDisliked, passMark, pullOf, unlowered, type FitBook } from '../tastes/taste-fit';
import { sameSeries } from '../tastes/taste-books';
import { AGAINST_FROM } from '../tastes/taste-constants';
import type { SavedTaste } from '../tastes/taste-identity';
import { latelyMatch } from './lately';
import { FIT_RANGE } from './picking-constants';

/** What one book is to each taste, by the taste's place in the list. */
export interface Judgement {
  /** Null where it cannot be compared: another kind of book. */
  fits: (number | null)[];
  /** The same without what an unknown shelf took off. */
  unlowered: (number | null)[];
  /** What the best loved books of each taste add to its fit, for the score alone. */
  pulls: number[];
  /** The same for each recent book that may name a row. */
  recentFits: (number | null)[];
  /** How alike it is to the nearest book the reader rated low or gave up on. */
  disliked: number;
  lately?: (number | null)[];
  /** The same for each taste, by the dismissed books that belong to it. */
  dismissed: number[];
  /** By every dismissed book, also one that belongs to no taste. */
  dismissedNear: number;
}

export interface JudgedTaste {
  taste: SavedTaste;
  mark: number;
}

/** Compares books with the reader's tastes, keeping only the numbers: a book's vectors are too large to hold for them all. */
export class TasteJudge {
  readonly tastes: readonly JudgedTaste[];
  private readonly cores: FitBook[][];
  private readonly recent: FitBook[][];
  private readonly recentMarks: number[];
  private readonly dismissed: FitBook[][];
  private readonly dismissedBy: ReadonlySet<string>[];
  private readonly allDismissed: readonly FitBook[];

  /**
   * `fitBooks` holds the reader's books by key. A recent book without one is compared with nothing. A dismissed book counts
   * only in the taste it is nearest to: it is a no to that book, not to the reader's other tastes. Outside them all, it
   * counts against its near copies.
   */
  constructor(
    tastes: readonly SavedTaste[],
    private readonly disliked: readonly FitBook[],
    recentKeys: readonly (string | null)[],
    fitBooks: ReadonlyMap<string, FitBook>,
    private readonly scale: LikenessScale,
    dismissed: readonly FitBook[] = [],
    private readonly lately: readonly (FitBook | undefined)[] = [],
  ) {
    this.cores = tastes.map(({ core }) => core.flatMap(({ key }) => fitBooks.get(key) ?? []));
    this.tastes = tastes.map((taste, index) => ({ taste, mark: passMark(this.cores[index], scale) }));
    this.recent = recentKeys.map((key) => [fitBooks.get(key ?? '') ?? []].flat());
    this.recentMarks = this.recent.map((alone) => passMark(alone, scale));
    this.dismissed = tastes.map(() => []);
    this.allDismissed = dismissed;
    for (const book of dismissed) this.dismissed[this.nearestTaste(book)]?.push(book);
    this.dismissedBy = this.dismissed.map((books) => new Set(books.flatMap(({ authors }) => authors.map(authorToken).filter(Boolean))));
  }

  /** Null when no reader has said enough of the book: its description is not enough to go on. */
  judge(book: FitBook): Judgement | null {
    if (book.point.known === 'blurb' || !book.point.readers) return null;
    // The dismissed book itself is unwanted in every taste.
    const itself = this.dismissed.flat().filter((other) => other.key === book.key || sameSeries(other, book));
    const fits = this.cores.map((core) => fitTo(core, book, this.scale));
    return {
      fits,
      unlowered: fits.map((fit, taste) => (fit === null ? null : unlowered(this.cores[taste], book, fit))),
      pulls: this.cores.map((core, taste) => (fits[taste] === null ? 0 : pullOf(core, book, fits[taste], this.scale))),
      recentFits: this.recent.map((alone) => fitTo(alone, book, this.scale)),
      ...(this.lately.length && { lately: this.lately.map((source) => latelyMatch(source, book, this.scale)) }),
      disliked: nearestDisliked(book, this.disliked, this.scale),
      dismissed: this.dismissed.map((books) => nearestDisliked(book, [...books, ...itself], this.scale)),
      dismissedNear: nearestDisliked(book, this.allDismissed, this.scale),
    };
  }

  /** How alike a book is to the nearest disliked one that counts in these tastes. */
  dislikedIn({ disliked, dismissed }: Judgement, tastes: readonly number[]): number {
    return Math.max(disliked, ...tastes.map((taste) => dismissed[taste]));
  }

  /** The authors of the dismissed books that belong to these tastes. */
  dismissedAuthors(tastes: readonly number[]): ReadonlySet<string> {
    return tastes.length === 1 ? this.dismissedBy[tastes[0]] : new Set(tastes.flatMap((taste) => [...this.dismissedBy[taste]]));
  }

  /** The taste a book fits best, hidden ones too: the closest one when it passes none, and -1 when it compares with none. */
  private nearestTaste(book: FitBook): number {
    const fits = this.cores.map((core) => {
      const fit = fitTo(core, book, this.scale);
      return fit === null ? -Infinity : unlowered(core, book, fit);
    });
    const passed = fits.map((fit, taste) => (fit >= this.tastes[taste].mark ? fit : -Infinity));
    const among = passed.some((fit) => fit > -Infinity) ? passed : fits;
    const best = Math.max(...among);
    return best > -Infinity ? among.indexOf(best) : -1;
  }

  passes({ fits }: Judgement, taste: number): boolean {
    const fit = fits[taste];
    return fit !== null && fit >= this.tastes[taste].mark;
  }

  passesRecent({ recentFits }: Judgement, recent: number): boolean {
    const fit = recentFits[recent];
    return fit !== null && fit >= this.recentMarks[recent];
  }

  /** How far over the mark of its best shown taste a book is, or null when it is in none. */
  over(judgement: Judgement): number | null {
    const over = this.tastes.flatMap(({ taste, mark }, index) =>
      !taste.hidden && this.passes(judgement, index) ? [judgement.fits[index]! - mark] : [],
    );
    return over.length ? Math.max(...over) : null;
  }

  /** In no taste, hidden ones too, and not like a book the reader turned down. A taste that cannot be measured might hold it. */
  isOutside(judgement: Judgement): boolean {
    return (
      Math.max(judgement.disliked, judgement.dismissedNear) <= AGAINST_FROM &&
      this.tastes.every(({ mark }, index) => this.cores[index].length > 0 && (judgement.unlowered[index] ?? -Infinity) < mark)
    );
  }
}

/** The fit as a part of the score, from 0 to 1. */
export function fitPart(fit: number, disliked: number): number {
  return Math.min(1, Math.max(0, (fit - against(disliked, fit)) / FIT_RANGE));
}
