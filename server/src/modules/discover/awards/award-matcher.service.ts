import { languageSubtagOf, MetadataProviderKey, parseSeriesIndex, type MetadataCandidate, type MetadataField } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import { firstValueFrom, toArray } from 'rxjs';

import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import { MetadataFetchService } from '../../metadata-fetch/metadata-fetch.service';
import { stripHtml } from '../../metadata-fetch/providers/provider-utils';
import { MetadataPreferencesService } from '../../metadata-preferences/metadata-preferences.service';
import { EXCLUDED_PICK_TITLE_PATTERN } from '../discover.constants';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { sameWork, workKey, workTitleParts } from '../pipeline/work-identity';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import type { AwardBook } from './award-parser';

// The registration groups for books published in English: 978-0, 978-1 and 979-8.
const ENGLISH_ISBN = /^(?:978[01]|9798)/;

const COMPANION = /\b(?:study guide|summary|analysis|workbook|graphic novel|preview|sampler|sneak peek|excerpt)\b/i;
const NOVEL_SUFFIX = /[\s:,-]+a novel$/i;

function englishIsbn13(isbn: string | null | undefined): string | null {
  const isbn13 = canonicalIsbn13(isbn);
  return isbn13 && ENGLISH_ISBN.test(isbn13) ? isbn13 : null;
}

function isSameBook({ provider, mediaKind, title, subtitle, authors, language }: MetadataCandidate, book: AwardBook): boolean {
  return (
    // These awards are for books published in English, so another language means a translation.
    (languageSubtagOf(language) ?? 'en') === 'en' &&
    provider !== MetadataProviderKey.COMICVINE &&
    mediaKind !== 'comic' &&
    !!title &&
    !EXCLUDED_PICK_TITLE_PATTERN.test(title) &&
    (!COMPANION.test(`${title} ${subtitle ?? ''}`) || COMPANION.test(book.title)) &&
    sameWork(book, { title, authors: authors ?? [] })
  );
}

function hasExactTitle({ title = '' }: MetadataCandidate, book: AwardBook): boolean {
  return workTitleParts(title.replace(NOVEL_SUFFIX, '')).full === workTitleParts(book.title).full;
}

function rank(provider: MetadataProviderKey, order: MetadataProviderKey[]): number {
  const position = order.indexOf(provider);
  return position === -1 ? order.length : position;
}

/** The book as the award page gives it, before any provider adds to it. */
export function unmatchedAwardItem(book: AwardBook): BuiltItem {
  return {
    workKey: workKey(book),
    title: book.title,
    subtitle: null,
    authors: book.authors,
    seriesName: null,
    seriesIndex: null,
    coverUrl: null,
    year: null,
    description: null,
    audibleId: null,
    isbn13: null,
    language: null,
    reason: { kind: 'award', result: book.result },
  };
}

@Injectable()
export class AwardMatcherService {
  constructor(
    @Inject(MetadataFetchService) private readonly metadata: Pick<MetadataFetchService, 'search'>,
    @Inject(MetadataPreferencesService) private readonly preferences: Pick<MetadataPreferencesService, 'getGlobal'>,
  ) {}

  async match(book: AwardBook): Promise<{ item: BuiltItem; matched: boolean; failed: boolean }> {
    const { fields } = await this.preferences.getGlobal();
    const search = this.metadata.search({ title: book.title, author: book.authors[0], mediaKind: 'ebook', includeAudiobookProviders: true });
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
    return {
      item: {
        ...unmatchedAwardItem(book),
        seriesName: series?.seriesName?.trim() ?? null,
        seriesIndex: parseSeriesIndex(series?.seriesIndex),
        coverUrl: first('cover', (candidate) => candidate.coverUrl),
        year:
          first('originalPublishedYear', (candidate) => candidate.originalPublishedYear) ??
          first('publishedYear', (candidate) => candidate.publishedYear),
        description: first('description', ({ description }) => description && stripHtml(description)),
        // No rule covers Audible IDs; this one ranks the audiobook sources.
        audibleId: first('audioCover', (candidate) => normalizeDiscoverAsin(candidate.audibleId)),
        isbn13: first('isbn', ({ isbn13, isbn10 }) => englishIsbn13(isbn13) ?? englishIsbn13(isbn10)),
      },
      matched: accepted.length > 0,
      failed: events.some((event) => event.kind === 'status'),
    };
  }
}
