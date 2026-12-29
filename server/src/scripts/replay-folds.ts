import type { DismissedWork } from '../modules/recommendations/pipeline/dismissed-work';
import type { LikedWork } from '../modules/recommendations/pipeline/liked-work';
import type { ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import { sameWork, workKey, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import { sameSeries, type SeriesRef, type TasteBook } from '../modules/recommendations/tastes/taste-books';
import type { SavedTaste, TasteWork } from '../modules/recommendations/tastes/taste-identity';
import type { ReaderTastes } from '../modules/recommendations/tastes/taste-store.repository';

type Dismissal = DismissedWork & { createdAt?: Date };
type SeriesWork = WorkRef & { seriesName?: string | null };

/** All that is known of a reader at one time. */
export interface ReaderPast {
  rows: ReadingRow[];
  liked: LikedWork[];
  dismissed: Dismissal[];
  requests: { work: WorkRef & { seriesName: string | null; audibleId: string | null }; at: Date }[];
}

/** The reader's books with one rated for this run only, as in "Some title=10": out of ten. */
export function rated(rows: ReadingRow[], rating: string): ReadingRow[] {
  const [, title = '', points] = /^(.+)=(\d+)$/.exec(rating.trim()) ?? [];
  const value = Number(points);
  const named = rows.filter((row) => title && row.title.toLowerCase().startsWith(title.trim().toLowerCase()));
  const [book] = named.sort((a, b) => a.title.length - b.title.length);
  if (!book || !(value >= 1 && value <= 10)) throw new Error(`No book of the reader's, or no rating from 1 to 10, in "${rating}".`);
  return rows.map((row) => (row === book ? { ...row, rating: value / 2, enjoyment: null, ratedAt: new Date() } : row));
}

export interface HiddenSeries {
  book: TasteBook;
  /** When the reader began it. */
  startedAt: Date;
  /** How the library spells it, by each of its volumes. */
  works: (WorkRef & SeriesRef)[];
}

function inSeries(works: readonly (WorkRef & SeriesRef)[], work: SeriesWork): boolean {
  const ref = { authors: work.authors, seriesName: work.seriesName ?? null };
  return works.some((own) => sameSeries(own, ref) || sameWork(own, work));
}

export function isHidden({ works }: HiddenSeries, work: SeriesWork): boolean {
  return inSeries(works, work);
}

/** The liked series begun last, newest first. One without a start date cannot be placed in time and is only counted. */
export function heldOutSeries(books: readonly TasteBook[], rows: readonly ReadingRow[], count: number): { held: HiddenSeries[]; undated: number } {
  const dated: HiddenSeries[] = [];
  let undated = 0;
  for (const book of books) {
    if (book.verdict <= 0) continue;
    const own = rows.filter((row) => inSeries([book], row));
    const starts = own.flatMap(({ startedAt, firstSessionAt, finishedAt }) => {
      const begun = [startedAt, firstSessionAt].flatMap((at) => at?.getTime() ?? []);
      return begun.length ? begun : (finishedAt?.getTime() ?? []);
    });
    if (starts.length) dated.push({ book, startedAt: new Date(Math.min(...starts)), works: [book, ...own] });
    else undated++;
  }
  dated.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || (a.book.key < b.book.key ? -1 : 1));
  return { held: dated.slice(0, count), undated };
}

/** The reader as they were when they began the series, without it and without every book started or finished since. */
export function readerBefore(reader: ReaderPast, hidden: HiddenSeries): ReaderPast {
  const cut = hidden.startedAt.getTime();
  const later = (at: Date | null | undefined) => !!at && at.getTime() >= cut;
  const earlier = (at: Date | null) => (later(at) ? null : at);
  return {
    rows: reader.rows
      .filter(
        (row) =>
          !isHidden(hidden, row) &&
          !later(row.startedAt) &&
          !later(row.firstSessionAt) &&
          !later(row.finishedAt) &&
          [row.startedAt, row.firstSessionAt, row.finishedAt, row.lastSessionAt].some((at) => at && !later(at)),
      )
      .map((row) => ({
        ...row,
        ...(later(row.ratedAt) && { rating: null, enjoyment: null, cawpile: null, cawpileVariant: null }),
        // A snapshot cannot establish when an unfinished book crossed a progress threshold.
        progress: null,
        ...(later(row.statusChangedAt) && row.status === 'abandoned' && { status: 'reading' }),
        ratedAt: earlier(row.ratedAt),
        statusChangedAt: earlier(row.statusChangedAt),
        lastSessionAt: earlier(row.lastSessionAt),
      })),
    liked: reader.liked.filter((work) => !later(work.createdAt) && !isHidden(hidden, work)),
    dismissed: reader.dismissed.filter((work) => !later(work.createdAt) && !isHidden(hidden, work)),
    requests: reader.requests.filter(({ work, at }) => !later(at) && !isHidden(hidden, work)),
  };
}

/** The saved tastes with only the books the reader still has. The groups themselves were formed with the later ones. */
export function tastesBefore(saved: ReaderTastes | null, { rows, liked }: Pick<ReaderPast, 'rows' | 'liked'>): ReaderTastes | null {
  if (!saved) return null;
  const left = [...rows, ...liked];
  const keys = new Set(left.map(workKey));
  const kept = (work: TasteWork) => keys.has(work.key) || left.some((own) => sameSeries(own, work));
  const trim = (tastes: readonly SavedTaste[] = []) =>
    tastes.map((taste) => ({ ...taste, core: taste.core.filter(kept), also: taste.also.filter(kept) })).filter(({ core }) => core.length);
  return {
    ...saved,
    tastes: trim(saved.tastes),
    resting: trim(saved.resting),
    alone: saved.alone.filter(kept),
    unknown: saved.unknown.filter(kept),
    judged: saved.judged?.filter((key) => keys.has(key)),
  };
}

/** The taste that holds a book, the one it is at the core of before one it only also suits. */
export function tasteOf(tastes: readonly SavedTaste[], book: TasteWork): SavedTaste | undefined {
  const holds = (works: readonly TasteWork[]) => works.some((work) => work.key === book.key || sameSeries(work, book));
  return tastes.find(({ core }) => holds(core)) ?? tastes.find(({ also }) => holds(also));
}
