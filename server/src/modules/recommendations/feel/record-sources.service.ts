import { Injectable, Logger, Optional } from '@nestjs/common';

import { CriticPagesService } from '../critics/critic-pages.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { NprWriteupsService } from '../opinions/npr-writeups.service';
import { opinionBook } from '../opinions/opinion-sources';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { savedBookPage, savedBookPages } from '../providers/goodreads-book-page';
import { savedThreadWords, savedThreadWordsOf } from '../threads/thread-words';
import type { QueuedFeelBook } from './feel.service';
import {
  aiReviews,
  HARDCOVER_DUE,
  HARDCOVER_REVIEWS,
  SAVED_REVIEWS_VERSION,
  type MoreText,
  type ReaderReview,
  type RecordSource,
  type SavedReviews,
} from './reader-reviews';

export interface SavedText extends MoreText {
  /** Goodreads readers' genres, when the book's page is saved. */
  genres?: string[];
}

/** The text saved for a book's record beyond Audible and the Guardian. */
@Injectable()
export class RecordSourcesService {
  private readonly logger = new Logger(RecordSourcesService.name);

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly npr: NprWriteupsService,
    @Optional() private readonly criticPages?: CriticPagesService,
  ) {}

  /** Reads saved data only. A source that cannot be read gives nothing, never an error. */
  async forBook(book: QueuedFeelBook): Promise<SavedText> {
    const key = workKey(book);
    const { goodreadsId } = book;
    const [hardcover, page, threads, npr, critics] = await Promise.all([
      this.saved('hardcover', `workKey=${key}`, () => this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)),
      goodreadsId ? this.saved('goodreads', `workKey=${key}`, () => savedBookPage(this.cache, goodreadsId)) : undefined,
      this.saved('reddit', `workKey=${key}`, () => savedThreadWords(this.cache, key)),
      this.saved('npr', `workKey=${key}`, () => this.npr.forBook(opinionBook(book))),
      this.criticPages?.forBook(opinionBook(book)),
    ]);
    return {
      critics: [...(npr ?? []), ...(critics ?? [])],
      hardcover: aiReviews(hardcover?.reviews),
      goodreads: page?.reviews ?? [],
      threads: threads?.map(({ text }) => text) ?? [],
      ...(page ? { genres: page.genres } : {}),
    };
  }

  /**
   * The saved sources that have text for each book, by work key; a book with none is absent. A record written after this
   * names every one of them in its `from`, or the book would be written again every day. NPR is left out: it is
   * read one book at a time, so its text is used at the record's next write. Never throws.
   */
  async withText(books: QueuedFeelBook[]): Promise<Map<string, RecordSource[]>> {
    const keys = [...new Set(books.map(workKey))];
    const pageIds = [...new Set(books.flatMap(({ goodreadsId }) => goodreadsId ?? []))];
    const fields = `books=${keys.length}`;
    const [hardcover, pages, threads, critics] = await Promise.all([
      keys.length ? this.saved('hardcover', fields, () => this.cache.getMany<SavedReviews>('feel', HARDCOVER_REVIEWS, keys)) : undefined,
      pageIds.length ? this.saved('goodreads', fields, () => savedBookPages(this.cache, pageIds)) : undefined,
      keys.length ? this.saved('reddit', fields, () => savedThreadWordsOf(this.cache, keys)) : undefined,
      this.criticPages?.withText(books),
    ]);
    const found = new Map<string, RecordSource[]>();
    const add = (key: string, source: RecordSource, texts: readonly unknown[] | undefined) => {
      const named = found.get(key) ?? [];
      if (texts?.length && !named.includes(source)) found.set(key, [...named, source]);
    };
    for (const book of books) {
      const key = workKey(book);
      add(key, 'hardcover', aiReviews(hardcover?.get(key)?.reviews));
      if (book.goodreadsId) add(key, 'goodreads', pages?.get(book.goodreadsId)?.reviews);
      add(key, 'reddit', threads?.get(key));
      for (const site of critics?.get(key) ?? []) add(key, site, [site]);
    }
    return found;
  }

  /** Replaces the book's saved reviews, also with none, and ends its wait for them. Never throws; false when that could not be written. */
  async saveHardcover(book: WorkRef, reviews: ReaderReview[]): Promise<boolean> {
    const key = workKey(book);
    const startedAt = Date.now();
    try {
      const value: SavedReviews = { savedAt: startedAt, reviews, version: SAVED_REVIEWS_VERSION };
      await this.cache.set('feel', HARDCOVER_REVIEWS, key, value);
      await this.cache.removeDue('feel', HARDCOVER_DUE, key);
      return true;
    } catch (error) {
      this.logger.warn(
        `[discover.record_source_save] [fail] workKey=${key} source=hardcover reviews=${reviews.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="write failed" - could not save reviews for the book record`,
      );
      return false;
    }
  }

  private async saved<T>(source: RecordSource, fields: string, read: () => Promise<T | undefined>): Promise<T | undefined> {
    const startedAt = Date.now();
    try {
      return await read();
    } catch (error) {
      this.logger.warn(
        `[discover.record_source_read] [fail] ${fields} source=${source} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="read failed" - could not read a saved source for the book record`,
      );
      return undefined;
    }
  }
}

/** Only the class is logged: a database or JSON error's message can repeat the review text. */
function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
