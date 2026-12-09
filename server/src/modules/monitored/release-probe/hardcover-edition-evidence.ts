import type { MonitoredFormat } from '@bookorbit/types';

import { isbn10FromIsbn13 } from '../../../common/text-match/isbn-normalize';
import { isPublishedDateKey } from '../../../common/utils/published-date.utils';
import type { HardcoverEditionsProbeBook } from '../providers/hardcover-catalog.types';
import type { EditionEvidence, HardcoverEvidence, HardcoverProbeBook, HardcoverProbeEdition, PhysicalEditionEvidence } from './release-probe.types';

export type EditionFormat = MonitoredFormat | 'physical';

const FORMAT_BY_ID: Record<number, EditionFormat | undefined> = { 1: 'physical', 2: 'audiobook', 4: 'ebook' };

const EBOOK_EDITION_FORMAT = /\b(kindle|e-?book|epub|nook|kobo)\b/i;

const AUDIBLE_ORIGINALS_PUBLISHER = /^audible originals?\b/i;

/** Hardcover files some Kindle editions as print; their own format text is the better witness. */
export function editionFormatOf(edition: Pick<HardcoverProbeEdition, 'readingFormatId' | 'editionFormat'>): EditionFormat | undefined {
  if (edition.readingFormatId === 1 && edition.editionFormat && EBOOK_EDITION_FORMAT.test(edition.editionFormat)) return 'ebook';
  return FORMAT_BY_ID[edition.readingFormatId ?? -1];
}

const FAR_FUTURE_DAYS = 548;

function isPlaceholderDate(value: string): boolean {
  return value.endsWith('-01-01') || value.endsWith('-12-31');
}

function daysAfterToday(date: string, today: string): number {
  return (Date.parse(`${date}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000;
}

export function isStrongEdition(edition: HardcoverProbeEdition, today: string): boolean {
  // A listing this far out is an announcement rather than something anybody can buy, and its ids
  // routinely turn out dead, so no identifier makes it strong.
  if (edition.releaseDate && daysAfterToday(edition.releaseDate, today) > FAR_FUTURE_DAYS) return false;
  return edition.asin !== null || edition.isbn13 !== null || edition.isbn10 !== null || edition.usersCount >= 10;
}

/**
 * The language a book is mostly edited in, so a non-English work is not stripped of every edition.
 * The most shelved edition that declares a language wins; editions with no language stay in.
 */
export function dominantLanguage(book: HardcoverProbeBook): string | null {
  let dominant: HardcoverProbeEdition | null = null;
  for (const edition of book.editions) {
    if (edition.languageCode === null) continue;
    if (dominant === null || edition.usersCount > dominant.usersCount) dominant = edition;
  }
  return dominant?.languageCode ?? null;
}

export function editionsForFormat(format: EditionFormat, book: HardcoverProbeBook, language: string | null): HardcoverProbeEdition[] {
  return book.editions.filter(
    (edition) => editionFormatOf(edition) === format && (language === null || edition.languageCode === null || edition.languageCode === language),
  );
}

function seedsFrom(editions: HardcoverProbeEdition[]): string[] {
  const seeds: string[] = [];
  const seen = new Set<string>();
  for (const edition of editions) {
    for (const seed of [edition.asin, edition.isbn10, isbn10FromIsbn13(edition.isbn13)]) {
      if (seed && !seen.has(seed)) {
        seen.add(seed);
        seeds.push(seed);
      }
    }
  }
  return seeds;
}

function preciseEditions(editions: HardcoverProbeEdition[]): HardcoverProbeEdition[] {
  return editions
    .filter((edition) => edition.releaseDate !== null && isPublishedDateKey(edition.releaseDate) && !isPlaceholderDate(edition.releaseDate))
    .sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!));
}

/** Only a print edition somebody can buy or has shelved is dated, so a placeholder never becomes an ebook guess. */
function physicalEvidence(book: HardcoverProbeBook, today: string, language: string | null): PhysicalEditionEvidence {
  const editions = editionsForFormat('physical', book, language);
  const strong = preciseEditions(editions).find((edition) => isStrongEdition(edition, today));
  return { count: editions.length, date: strong?.releaseDate ?? null, precision: strong ? 'day' : null, seeds: seedsFrom(editions) };
}

function evidenceFor(format: MonitoredFormat, book: HardcoverProbeBook, today: string, language: string | null): EditionEvidence {
  const editions = editionsForFormat(format, book, language);
  const seeds = seedsFrom(editions);

  const dated = editions.filter((edition) => edition.releaseDate !== null);
  const precise = preciseEditions(dated);
  if (precise.length > 0) {
    // A zero-user placeholder dated earlier must not mask a real edition, so the earliest edition
    // that somebody can actually buy or has shelved wins over the earliest edition overall.
    const strong = precise.find((edition) => isStrongEdition(edition, today));
    const chosen = strong ?? precise[0];
    return { count: editions.length, date: chosen.releaseDate, precision: 'day', strength: strong ? 'strong' : 'weak', seeds };
  }

  if (dated.length > 0) {
    const year = dated.map((edition) => edition.releaseDate!.slice(0, 4)).sort()[0];
    const bookDate = book.releaseDate;
    if (bookDate && isPublishedDateKey(bookDate) && bookDate.startsWith(`${year}-`) && !isPlaceholderDate(bookDate)) {
      return { count: editions.length, date: bookDate, precision: 'day', strength: 'weak', seeds };
    }
    return { count: editions.length, date: year, precision: 'year', strength: 'weak', seeds };
  }

  return { count: editions.length, date: null, precision: null, strength: null, seeds };
}

export function buildHardcoverEvidence(book: HardcoverProbeBook, today: string): HardcoverEvidence {
  const language = dominantLanguage(book);
  return {
    ebook: evidenceFor('ebook', book, today, language),
    audiobook: evidenceFor('audiobook', book, today, language),
    physical: physicalEvidence(book, today, language),
    audibleOriginal: editionsForFormat('audiobook', book, language).some((edition) =>
      AUDIBLE_ORIGINALS_PUBLISHER.test(edition.publisherName?.trim() ?? ''),
    ),
  };
}

export function mapHardcoverProbeBook(raw: HardcoverEditionsProbeBook): HardcoverProbeBook {
  return {
    slug: raw.slug,
    releaseDate: raw.release_date,
    editions: raw.editions.map((edition): HardcoverProbeEdition => ({
      id: edition.id ?? null,
      readingFormatId: edition.reading_format_id,
      editionFormat: edition.edition_format ?? null,
      publisherName: edition.publisher?.name ?? null,
      releaseDate: edition.release_date,
      asin: edition.asin,
      isbn13: edition.isbn_13,
      isbn10: edition.isbn_10,
      usersCount: edition.users_count ?? 0,
      languageCode: edition.language?.code2 ?? null,
    })),
  };
}
