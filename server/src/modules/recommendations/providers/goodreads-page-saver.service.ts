import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { ReviewWantedRepository } from '../reviews/review-wanted.repository';
import { parseGoodreadsBookPage, saveBookPage, savedBookPage } from './goodreads-book-page';

const MAX_WAITING_PAGES = 5;

@Injectable()
export class GoodreadsPageSaverService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GoodreadsPageSaverService.name);
  private readonly queue: { bookId: string; html: string }[] = [];
  private draining = false;
  private dropped = 0;

  constructor(
    private readonly provider: GoodreadsProvider,
    private readonly store: DiscoverStoreRepository,
    private readonly wanted: ReviewWantedRepository,
  ) {}

  onModuleInit(): void {
    this.provider.onBookPage = this.onBookPage;
  }

  onModuleDestroy(): void {
    if (this.provider.onBookPage === this.onBookPage) this.provider.onBookPage = undefined;
    this.queue.length = 0;
  }

  private readonly onBookPage = (bookId: string, html: string): void => {
    const at = Date.now();
    void this.wanted.recordMetadataPage(at).catch((error: unknown) => {
      const errorClass = sanitizeLogValue(error instanceof Error ? error.name : 'UnknownError');
      this.logger.warn(
        `[discover.goodreads_page_save] [fail] durationMs=${Date.now() - at} errorClass="${errorClass}" error="could not record metadata page time" - Goodreads page time was not stored`,
      );
    });
    if (!/^\d{1,12}$/.test(bookId)) return;
    if (this.queue.length >= MAX_WAITING_PAGES) {
      this.dropped++;
      return;
    }
    this.queue.push({ bookId, html });
    if (this.draining) return;
    this.draining = true;
    setImmediate(() => void this.drainNext());
  };

  private async drainNext(): Promise<void> {
    const startedAt = Date.now();
    const page = this.queue.shift();
    if (page) await this.save(page.bookId, page.html);
    if (this.dropped) {
      this.logger.debug(
        `[discover.goodreads_page_save] [end] durationMs=${Date.now() - startedAt} dropped=${this.dropped} - dropped pages while the queue was full`,
      );
      this.dropped = 0;
    }
    if (this.queue.length) setImmediate(() => void this.drainNext());
    else this.draining = false;
  }

  private async save(bookId: string, html: string): Promise<void> {
    const startedAt = Date.now();
    let errorSummary = 'could not check saved page';
    try {
      const saved = await savedBookPage(this.store, bookId);
      if (saved && Date.now() - saved.savedAt < DAY_MS) return;
      errorSummary = 'could not parse page';
      const page = parseGoodreadsBookPage(html, bookId);
      errorSummary = 'could not store page';
      await saveBookPage(this.store, bookId, page);
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[discover.goodreads_page_save] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="${sanitizeLogValue(errorSummary)}" - could not save downloaded page`,
      );
    }
  }
}
