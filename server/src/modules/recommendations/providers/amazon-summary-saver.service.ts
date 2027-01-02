import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { ReviewSummaryListener } from '../../metadata-fetch/providers/amazon/amazon-review-summary';
import { AmazonProvider } from '../../metadata-fetch/providers/amazon/amazon.provider';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { normalizeDiscoverAsin } from './audible-similar.client';

/** The domain, in the `feel` kind, of the summaries saved by ASIN. */
export const AMAZON_SUMMARIES = 'amazon-summary';

export interface SavedAmazonSummary {
  text: string;
  url: string;
  savedAt: number;
}

@Injectable()
export class AmazonSummarySaverService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AmazonSummarySaverService.name);

  constructor(
    private readonly provider: AmazonProvider,
    private readonly store: DiscoverStoreRepository,
  ) {}

  onModuleInit(): void {
    this.provider.onReviewSummary = this.onReviewSummary;
  }

  onModuleDestroy(): void {
    if (this.provider.onReviewSummary === this.onReviewSummary) this.provider.onReviewSummary = undefined;
  }

  private readonly onReviewSummary: ReviewSummaryListener = (asin, url, text) => {
    const key = normalizeDiscoverAsin(asin);
    if (key && text) void this.save(key, url, text);
  };

  private async save(asin: string, url: string, text: string): Promise<void> {
    const startedAt = Date.now();
    let errorSummary = 'could not check saved summary';
    try {
      const saved = await this.store.get<SavedAmazonSummary>('feel', AMAZON_SUMMARIES, asin);
      if (saved?.text === text && Date.now() - saved.savedAt < DAY_MS) return;
      errorSummary = 'could not store summary';
      await this.store.set('feel', AMAZON_SUMMARIES, asin, { text, url, savedAt: Date.now() } satisfies SavedAmazonSummary);
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[discover.amazon_summary_save] [fail] asin=${asin} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="${sanitizeLogValue(errorSummary)}" - could not save the review summary`,
      );
    }
  }
}
