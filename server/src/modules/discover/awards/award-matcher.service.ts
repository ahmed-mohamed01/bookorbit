import { languageSubtagOf, MetadataProviderKey, parseSeriesIndex, type MetadataCandidate, type MetadataField } from '@bookorbit/types';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { firstValueFrom, toArray } from 'rxjs';

import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { ProviderRegistry } from '../../metadata-fetch/provider-registry';
import { MetadataFetchService } from '../../metadata-fetch/metadata-fetch.service';
import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import { MetadataPreferencesService } from '../../metadata-preferences/metadata-preferences.service';
import type { ListBook } from '../lists/list-book';
import { EXCLUDED_PICK_TITLE_PATTERN } from '../discover.constants';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { sameWork, workKey, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import type { AwardBook } from './award-parser';
import { AWARD_LANGUAGE } from './award.config';

// The registration groups for books published in English: 978-0, 978-1 and 979-8.
const ENGLISH_ISBN = /^(?:978[01]|9798)/;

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
    coverUrl: null,
    year: null,
    description: null,
    audibleId: null,
    isbn13: book.isbn13 ?? null,
    language: AWARD_LANGUAGE,
    reason,
  };
}

@Injectable()
export class AwardMatcherService {
  constructor(
    @Inject(MetadataFetchService) private readonly metadata: Pick<MetadataFetchService, 'search'>,
    @Inject(MetadataPreferencesService) private readonly preferences: Pick<MetadataPreferencesService, 'getGlobal'>,
    @Optional() @Inject(ProviderRegistry) private readonly providers?: Pick<ProviderRegistry, 'all'>,
  ) {}

  match(book: AwardBook): Promise<{ item: BuiltItem; matched: boolean; failed: boolean }> {
    return this.matchTitle(book, unmatchedAwardItem(book));
  }

  async matchTitle(book: WorkRef, fallback: BuiltItem, curated = false): Promise<{ item: BuiltItem; matched: boolean; failed: boolean }> {
    const { fields } = await this.preferences.getGlobal();
    const params = {
      title: book.title,
      author: book.authors[0],
      mediaKind: 'ebook' as const,
      includeAudiobookProviders: true,
    };
    const keys = curated
      ? [MetadataProviderKey.AUDIBLE, MetadataProviderKey.OPEN_LIBRARY, MetadataProviderKey.GOOGLE]
      : this.providers
          ?.all()
          .map(({ key }) => key)
          .filter((key) => key !== MetadataProviderKey.GOODREADS);
    const search = keys ? this.metadata.search(params, keys) : this.metadata.search(params);
    const events = await firstValueFrom(search.pipe(toArray()));

    const accepted = events
      .flatMap((event) => (event.kind === 'candidate' && isSameBook(event.candidate, book) ? [event.candidate] : []))
      // Providers answer in any order, so those a field's rule leaves out need a fixed one.
      .sort((a, b) => a.provider.localeCompare(b.provider));
    const exact = new Set(accepted.filter((candidate) => hasExactTitle(candidate, book)));
    const first = <T>(field: MetadataField, read: (candidate: MetadataCandidate) => T | null | undefined): T | null => {
      const { providers } = fields[field];
      // "Title: Book Two" passes as "Title", so an exact title goes first.
      const ranked = accepted.toSorted(
        (a, b) => Number(exact.has(b)) - Number(exact.has(a)) || rank(a.provider, providers) - rank(b.provider, providers),
      );
      for (const candidate of ranked) {
        const value = read(candidate);
        if (value) return value;
      }
      return null;
    };

    const series = first('seriesName', (candidate) => (candidate.seriesName?.trim() ? candidate : null));
    const item: BuiltItem = {
      ...fallback,
      seriesName: series?.seriesName?.trim() ?? fallback.seriesName,
      seriesIndex: parseSeriesIndex(series?.seriesIndex) ?? fallback.seriesIndex,
      coverUrl: first('cover', (candidate) => candidate.coverUrl),
      year:
        first('originalPublishedYear', (candidate) => candidate.originalPublishedYear) ??
        first('publishedYear', (candidate) => candidate.publishedYear),
      description: first('description', ({ description }) => description && htmlToPlainText(description, { preserveLineBreaks: true })),
      // No rule covers Audible IDs; this one ranks the audiobook sources.
      audibleId: first('audioCover', (candidate) => normalizeDiscoverAsin(candidate.audibleId)),
      isbn13: first('isbn', ({ isbn13, isbn10 }) => englishIsbn13(isbn13) ?? englishIsbn13(isbn10)) ?? fallback.isbn13,
    };
    const matched = accepted.length > 0;
    // Once the others gave a cover and an ID, a failed provider is no reason to search the book again.
    const complete = matched && !!item.coverUrl && !!(item.audibleId || item.isbn13);
    return { item, matched, failed: !complete && events.some((event) => event.kind === 'status') };
  }
}
