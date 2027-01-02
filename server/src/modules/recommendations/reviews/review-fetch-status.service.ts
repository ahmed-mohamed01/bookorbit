import type { DiscoverReviewFetching, DiscoverReviewFetchingUpdate } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { discoverListsConfig } from '../lists/list.config';
import { GoodreadsReviewsService } from '../providers/goodreads-reviews.service';
import { RedditBookReviewsService } from '../threads/reddit-book-reviews.service';
import { RedditReadsRepository } from '../threads/reddit-reads.repository';
import { RedditClient, redditReadsKeptForOpens } from '../threads/reddit.client';
import { RedditLookupFailuresService } from './reddit-lookup-failures.service';
import { ReviewFetchSettingsService } from './review-fetch-settings.service';
import { ReviewWantedRepository } from './review-wanted.repository';

type Settings = DiscoverReviewFetching['settings'];

@Injectable()
export class ReviewFetchStatusService {
  constructor(
    private readonly providers: ProviderConfigService,
    private readonly settings: ReviewFetchSettingsService,
    private readonly reddit: RedditClient,
    private readonly redditReviews: RedditBookReviewsService,
    private readonly reads: RedditReadsRepository,
    private readonly failures: RedditLookupFailuresService,
    private readonly goodreads: GoodreadsReviewsService,
    private readonly wanted: ReviewWantedRepository,
    @Inject(discoverListsConfig.KEY) private readonly config: Pick<ConfigType<typeof discoverListsConfig>, 'redditMonthlyReads'>,
  ) {}

  get(): Promise<DiscoverReviewFetching> {
    return this.status(this.settings.read());
  }

  async save({ restartGoodreads, ...change }: DiscoverReviewFetchingUpdate): Promise<DiscoverReviewFetching> {
    if (restartGoodreads) await this.goodreads.restart();
    if (!Object.values(change).some((value) => value !== undefined)) return this.get();
    const settings = await this.settings.set(change);
    if (change.goodreadsReviews !== undefined) this.goodreads.backgroundChanged(settings.goodreadsReviews);
    return this.status(settings);
  }

  private async status(settings: Settings | Promise<Settings>): Promise<DiscoverReviewFetching> {
    const saved = await settings;
    const day = new Date().toISOString().slice(0, 10);
    const [providers, { lastStop, off }, booksWithReviews, usage, books, failures] = await Promise.all([
      this.providers.getConfig(),
      this.goodreads.stopStatus(),
      this.wanted.booksWithReviews(),
      this.reddit.status(saved),
      this.reads.get(`books:${day}`),
      this.failures.recent(),
    ]);
    const background = await this.redditReviews.backgroundStatus(saved, usage, books.reads);
    return {
      settings: {
        goodreadsReviews: saved.goodreadsReviews,
        redditReadsPerMonth: saved.redditReadsPerMonth,
        redditBooksPerDay: saved.redditBooksPerDay,
      },
      goodreads: { enabled: providers.goodreads.enabled, on: saved.goodreadsReviews, booksWithReviews, lastStop, off },
      reddit: {
        enabled: usage.enabled,
        month: usage.month,
        reads: usage.reads,
        cap: usage.cap,
        defaultReads: this.config.redditMonthlyReads,
        reviewReads: usage.reviewReads,
        reviewCap: usage.reviewCap,
        readsKeptForOpens: redditReadsKeptForOpens(usage.reviewCap),
        booksToday: books.reads,
        stopped: usage.stopped,
        background,
        ...(failures && { failures }),
      },
    };
  }
}
