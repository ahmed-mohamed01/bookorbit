import type { BuiltItem } from '../pipeline/pick-scoring';
import { isGoogleBooksCover, nextCoverCheck, needsCoverCheck, needsCoverSearch, type CoverCheckState } from '../pipeline/cover-check';
import { knownYear } from '../pipeline/listed-year';
import { sameWork } from '../pipeline/work-identity';
import { unmatchedAwardItem } from './award-matcher.service';
import type { AwardBook, AwardResult } from './award-parser';
import type { AwardItem, StoredAward } from './award-store.repository';
import type { AwardId } from './award.config';

export const AWARD_DAY_MS = 24 * 60 * 60_000;
const NOT_FOUND_MS = 30 * AWARD_DAY_MS;
const PARTIAL_MS = 7 * AWARD_DAY_MS;

/** A provider that keeps failing would otherwise send every matched book in the archive back to it each day. */
export function retryAfter(matched: boolean, failed: boolean | undefined): number {
  if (!failed) return NOT_FOUND_MS;
  return matched ? PARTIAL_MS : AWARD_DAY_MS;
}

type Metadata = Pick<BuiltItem, 'coverUrl' | 'year' | 'description' | 'audibleId' | 'isbn13' | 'seriesName' | 'seriesIndex'>;

export interface AwardBookDetail extends CoverCheckState {
  metadata: Metadata | null;
  retryAt: string | null;
  failed?: true;
}

export interface AwardYear extends AwardResult {
  details: (AwardBookDetail | null)[];
}

export type AwardCatalogBook = AwardBook & Partial<Pick<BuiltItem, 'audibleId' | 'isbn13'>>;
export interface AwardCatalogYear {
  awardId: AwardId;
  year: number;
  books: AwardCatalogBook[];
}

export function listedBook({ item }: AwardItem): AwardBook {
  const { title, authors, reason } = item;
  return { title, authors, result: reason.kind === 'award' ? reason.result : 'nominee' };
}

export function bookDetail({ item, matched, failed, coverChecked, coverSought, rejectedCovers }: AwardItem, attemptedAt: Date): AwardBookDetail {
  const { coverUrl, year, description, audibleId, isbn13, seriesName, seriesIndex } = item;
  return {
    metadata: matched ? { coverUrl, year, description, audibleId, isbn13, seriesName, seriesIndex } : null,
    retryAt: matched && !failed ? null : new Date(attemptedAt.getTime() + retryAfter(matched, failed)).toISOString(),
    ...(failed ? { failed } : {}),
    ...(matched && coverChecked ? { coverChecked } : {}),
    ...(matched && coverSought ? { coverSought } : {}),
    ...(rejectedCovers ? { rejectedCovers } : {}),
  };
}

export function yearFromLatest(saved: StoredAward): AwardYear {
  return {
    year: saved.year,
    books: saved.items.map(listedBook),
    details: saved.items.map((entry) => bookDetail(entry, saved.refreshedAt)),
  };
}

export function yearItems({ books, details }: AwardYear): AwardItem[] {
  return books.map((book, index) => {
    const detail = details[index];
    return {
      item: { ...unmatchedAwardItem(book), ...detail?.metadata, year: knownYear(detail?.metadata?.year) },
      matched: !!detail?.metadata,
      ...(detail?.failed ? { failed: detail.failed } : {}),
      ...(detail?.coverChecked ? { coverChecked: detail.coverChecked } : {}),
      ...(detail?.coverSought ? { coverSought: detail.coverSought } : {}),
      ...(detail?.rejectedCovers ? { rejectedCovers: detail.rejectedCovers } : {}),
    };
  });
}

/**
 * An earlier Google Books cover comes back only once it was judged real: before that it may be the "image not available"
 * picture, and a lookup that found nothing better must not bring it back.
 */
export function withEarlierDetails(item: BuiltItem, earlier: BuiltItem, earlierCoverChecked = false): BuiltItem {
  return {
    ...item,
    coverUrl: item.coverUrl ?? (earlierCoverChecked || !isGoogleBooksCover(earlier.coverUrl) ? earlier.coverUrl : null),
    year: item.year ?? earlier.year,
    description: item.description ?? earlier.description,
    audibleId: item.audibleId ?? earlier.audibleId,
    isbn13: item.isbn13 ?? earlier.isbn13,
    ...(item.seriesName ? {} : { seriesName: earlier.seriesName, seriesIndex: earlier.seriesIndex }),
  };
}

export function mergeYear(result: AwardResult, saved: AwardYear | undefined): AwardYear {
  const details = result.books.map((book) => {
    const index = saved?.books.findIndex((earlier) => sameListedBook(book, earlier));
    return index === undefined ? null : (saved?.details[index] ?? null);
  });
  return { ...result, details };
}

export function sameListedBook(book: AwardBook, earlier: AwardBook): boolean {
  return (
    earlier.title === book.title &&
    earlier.authors.length === book.authors.length &&
    earlier.authors.every((author) => book.authors.includes(author)) &&
    sameWork(book, earlier)
  );
}

export function bookDue(detail: AwardBookDetail | null, now: Date): boolean {
  return (
    !detail ||
    (detail.retryAt !== null && Date.parse(detail.retryAt) <= now.getTime()) ||
    needsCoverCheck(detail.metadata?.coverUrl, detail, now.getTime()) ||
    (!!detail.metadata && needsCoverSearch(detail.metadata.coverUrl, detail, now.getTime()))
  );
}

export function nextAttempt({ details }: AwardYear, now: Date): Date | null {
  if (details.some((detail) => !detail || (detail.metadata && !detail.retryAt && needsCoverSearch(detail.metadata.coverUrl, detail, now.getTime()))))
    return now;
  const retries = details.flatMap((detail) =>
    [detail?.retryAt, detail && nextCoverCheck(detail.metadata?.coverUrl, detail, now)].flatMap((at) => (at ? [Date.parse(at)] : [])),
  );
  return retries.length ? new Date(Math.min(...retries)) : null;
}
