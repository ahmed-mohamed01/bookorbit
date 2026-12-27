import { languageSubtagOf, MetadataProviderKey, parseSeriesIndex, type MetadataCandidate, type MetadataField } from '@bookorbit/types';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { firstValueFrom, toArray } from 'rxjs';

import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { ProviderRegistry } from '../../metadata-fetch/provider-registry';
import { MetadataFetchService, type MetadataSearchEvent } from '../../metadata-fetch/metadata-fetch.service';
import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import { MetadataPreferencesService } from '../../metadata-preferences/metadata-preferences.service';
import type { ListBook } from '../lists/list-book';
import { EXCLUDED_PICK_TITLE_PATTERN } from '../discover.constants';
import { knownYear } from '../pipeline/listed-year';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { authorToken, sameWork, seriesToken, workKey, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import { coverSearched, DiscoverCoverCheck } from '../pipeline/cover-check';
import type { AwardBook } from './award-parser';
import { AWARD_LANGUAGE } from './award.config';

// The registration groups for books published in English: 978-0, 978-1 and 979-8.
const ENGLISH_ISBN = /^(?:978[01]|9798)/;

// Amazon and Kobo open one page per result, about ten seconds a book, and Apple allows only about 20 searches a minute.
// The others alone complete nearly every book.
const SLOW_PROVIDERS = new Set<MetadataProviderKey>([MetadataProviderKey.AMAZON, MetadataProviderKey.ITUNES, MetadataProviderKey.KOBO]);

const COMPANION = /\b(?:study guide|summary|analysis|workbook|graphic novel|preview|sampler|sneak peek|excerpt)\b/i;
const NOVEL_SUFFIX = /[\s:,-]+a novel$/i;

function englishIsbn13(isbn: string | null | undefined): string | null {
  const isbn13 = canonicalIsbn13(isbn);
  return isbn13 && ENGLISH_ISBN.test(isbn13) ? isbn13 : null;
}

function isSameBook({ provider, mediaKind, title, subtitle, authors, language }: MetadataCandidate, book: WorkRef): boolean {
  return (
    // Another language means a translation.
    (languageSubtagOf(language) ?? AWARD_LANGUAGE) === AWARD_LANGUAGE &&
    provider !== MetadataProviderKey.COMICVINE &&
    mediaKind !== 'comic' &&
    !!title &&
    !EXCLUDED_PICK_TITLE_PATTERN.test(title) &&
    (!COMPANION.test(`${title} ${subtitle ?? ''}`) || COMPANION.test(book.title)) &&
    sameWork(book, { title, authors: authors ?? [] })
  );
}

function hasExactTitle({ title = '' }: MetadataCandidate, book: WorkRef): boolean {
  return workTitleParts(title.replace(NOVEL_SUFFIX, '')).full === workTitleParts(book.title).full;
}

function rank(provider: MetadataProviderKey, order: MetadataProviderKey[]): number {
  const position = order.indexOf(provider);
  return position === -1 ? order.length : position;
}

/** The book as the award page gives it, before any provider adds to it. */
export function unmatchedAwardItem(book: AwardBook): BuiltItem {
  return unmatchedItem(book, { kind: 'award', result: book.result });
}

export function unmatchedItem(book: WorkRef & Partial<ListBook>, reason: BuiltItem['reason']): BuiltItem {
  return {
    workKey: workKey(book),
    title: book.title,
    subtitle: null,
    authors: book.authors,
    seriesName: book.seriesName ?? null,
    seriesIndex: book.seriesIndex ?? null,
    // A list's own cover shows before the book is looked up.
    coverUrl: book.coverUrl ?? null,
    year: null,
    description: null,
    audibleId: null,
    isbn13: book.isbn13 ?? null,
    language: AWARD_LANGUAGE,
    reason,
  };
}

/** `coverChecked` is set when the chosen cover was judged real. */
export interface MatchResult {
  item: BuiltItem;
  matched: boolean;
  failed: boolean;
  coverChecked?: 3;
  candidate?: { title: string; authors: string[]; exact: boolean };
}

@Injectable()
export class AwardMatcherService {
  private slowSearch: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(MetadataFetchService) private readonly metadata: Pick<MetadataFetchService, 'search'>,
    @Inject(MetadataPreferencesService) private readonly preferences: Pick<MetadataPreferencesService, 'getGlobal'>,
    @Optional() @Inject(ProviderRegistry) private readonly providers?: Pick<ProviderRegistry, 'all'>,
    @Optional() @Inject(DiscoverCoverCheck) private readonly covers?: Pick<DiscoverCoverCheck, 'verdict'>,
  ) {}

  match(book: AwardBook, rejectedCovers: string[] = []): Promise<MatchResult> {
    return this.matchTitle(book, unmatchedAwardItem(book), rejectedCovers);
  }

  /**
   * The title of a series' first book, as the fast providers number it, when a page names only the series. The
   * candidate must be volume 1 of a series of that name by one of the authors, so a later volume never stands in.
   */
  async firstInSeries(series: string, authors: string[]): Promise<string | null> {
    const keys = this.providers
      ?.all()
      .map(({ key }) => key)
      .filter((key) => key !== MetadataProviderKey.GOODREADS && !SLOW_PROVIDERS.has(key));
    const params = { title: series, author: authors[0], mediaKind: 'ebook' as const, includeAudiobookProviders: true };
    const events = await firstValueFrom((keys ? this.metadata.search(params, keys) : this.metadata.search(params)).pipe(toArray()));
    const wanted = seriesToken(series);
    const people = new Set(authors.map(authorToken).filter(Boolean));
    const first = events.find(
      (event) =>
        event.kind === 'candidate' &&
        !!event.candidate.title &&
        seriesToken(event.candidate.seriesName ?? '') === wanted &&
        Number(parseSeriesIndex(event.candidate.seriesIndex)) === 1 &&
        (!people.size || (event.candidate.authors ?? []).some((author) => people.has(authorToken(author)))),
    );
    return first?.kind === 'candidate' ? (first.candidate.title ?? null) : null;
  }

  async matchTitle(book: WorkRef, fallback: BuiltItem, rejectedCovers: string[] = []): Promise<MatchResult> {
    const params = {
      title: book.title,
      author: book.authors[0],
      mediaKind: 'ebook' as const,
      includeAudiobookProviders: true,
    };
    // List and award books alike may ask every installed provider, so a cover one lacks another may have.
    const keys = this.providers
      ?.all()
      .map(({ key }) => key)
      .filter((key) => key !== MetadataProviderKey.GOODREADS);
    const search = (from?: MetadataProviderKey[]) =>
      firstValueFrom((from ? this.metadata.search(params, from) : this.metadata.search(params)).pipe(toArray()));
    if (!keys) return this.merge(book, fallback, rejectedCovers, await search());

    const slow = keys.filter((key) => SLOW_PROVIDERS.has(key));
    const events = await search(keys.filter((key) => !SLOW_PROVIDERS.has(key)));
    const result = await this.merge(book, fallback, rejectedCovers, events);
    const { coverUrl, description, audibleId, isbn13 } = result.item;
    // Google's cover is a last resort, so another is still worth asking for.
    const complete = result.matched && !coverSearched(coverUrl) && !!description && !!(audibleId || isbn13);
    if (complete || !slow.length) return result;
    // One book at a time, however many are looked up at once.
    const more = this.slowSearch.then(() => search(slow));
    this.slowSearch = more.catch(() => undefined);
    return this.merge(book, fallback, rejectedCovers, [...events, ...(await more)]);
  }

  private async merge(book: WorkRef, fallback: BuiltItem, rejectedCovers: string[], events: MetadataSearchEvent[]): Promise<MatchResult> {
    const { fields } = await this.preferences.getGlobal();
    const accepted = events
      .flatMap((event) => (event.kind === 'candidate' && isSameBook(event.candidate, book) ? [event.candidate] : []))
      // Providers answer in any order, so those a field's rule leaves out need a fixed one.
      .sort((a, b) => a.provider.localeCompare(b.provider));
    const exact = new Set(accepted.filter((candidate) => hasExactTitle(candidate, book)));
    const ranking = (field: MetadataField, last?: MetadataProviderKey) => {
      const { providers } = fields[field];
      // "Title: Book Two" passes as "Title", so an exact title goes first.
      return accepted.toSorted(
        (a, b) =>
          Number(a.provider === last) - Number(b.provider === last) ||
          Number(exact.has(b)) - Number(exact.has(a)) ||
          rank(a.provider, providers) - rank(b.provider, providers),
      );
    };
    const first = <T>(field: MetadataField, read: (candidate: MetadataCandidate) => T | null | undefined): T | null => {
      for (const candidate of ranking(field)) {
        const value = read(candidate);
        if (value) return value;
      }
      return null;
    };
    // The list's own cover comes first. Google has no cover for some books and then gives a scan of a text page, so its
    // cover is the last resort. A page, or a thumbnail too small for a card, is skipped.
    let coverChecked: 3 | undefined;
    const cover = async (): Promise<string | null> => {
      const candidates = [fallback.coverUrl, ...ranking('cover', MetadataProviderKey.GOOGLE).map(({ coverUrl }) => coverUrl)];
      for (const coverUrl of candidates) {
        if (!coverUrl || rejectedCovers.includes(coverUrl)) continue;
        if (this.covers) {
          const verdict = await this.covers.verdict(coverUrl);
          if (verdict === 'placeholder') continue;
          if (verdict === 'real') coverChecked = 3;
        }
        return coverUrl;
      }
      return null;
    };

    const series = first('seriesName', (candidate) => (candidate.seriesName?.trim() ? candidate : null));
    const item: BuiltItem = {
      ...fallback,
      seriesName: series?.seriesName?.trim() ?? fallback.seriesName,
      seriesIndex: parseSeriesIndex(series?.seriesIndex) ?? fallback.seriesIndex,
      coverUrl: await cover(),
      year:
        first('originalPublishedYear', (candidate) => knownYear(candidate.originalPublishedYear)) ??
        first('publishedYear', (candidate) => knownYear(candidate.publishedYear)),
      description: first('description', ({ description }) => description && htmlToPlainText(description, { preserveLineBreaks: true })),
      // No rule covers Audible IDs; this one ranks the audiobook sources.
      audibleId: first('audioCover', (candidate) => normalizeDiscoverAsin(candidate.audibleId)),
      isbn13: first('isbn', ({ isbn13, isbn10 }) => englishIsbn13(isbn13) ?? englishIsbn13(isbn10)) ?? fallback.isbn13,
    };
    const matched = accepted.length > 0;
    // Once the others gave a cover and an ID, a failed provider is no reason to search the book again.
    const complete = matched && !!item.coverUrl && !!(item.audibleId || item.isbn13);
    const titleMatch = ranking('title')[0];
    return {
      item,
      matched,
      failed: !complete && events.some((event) => event.kind === 'status'),
      ...(coverChecked ? { coverChecked } : {}),
      ...(titleMatch?.title ? { candidate: { title: titleMatch.title, authors: titleMatch.authors ?? [], exact: exact.has(titleMatch) } } : {}),
    };
  }
}
