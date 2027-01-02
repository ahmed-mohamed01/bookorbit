import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { appConfig, storageConfig } from '../../config/config';
import { DB } from '../../db';
import { AchievementEventsService } from '../achievement/achievement-events.service';
import { AchievementModule } from '../achievement/achievement.module';
import { AiConnectionService } from '../ai/ai-connection.service';
import { BookRequestModule } from '../book-request/book-request.module';
import { BookRequestService } from '../book-request/book-request.service';
import { LibraryModule } from '../library/library.module';
import { LibraryService } from '../library/library.service';
import { ProviderThrottleTracker } from '../metadata-fetch/provider-throttle.tracker';
import { AmazonProvider } from '../metadata-fetch/providers/amazon/amazon.provider';
import { GoodreadsProvider } from '../metadata-fetch/providers/goodreads/goodreads.provider';
import { HardcoverClient } from '../metadata-fetch/providers/hardcover/hardcover.client';
import { AudibleDiscoveryService } from '../metadata-fetch/audible-discovery.service';
import { MonitoredModule } from '../monitored/monitored.module';
import { MonitoredService } from '../monitored/monitored.service';
import { NotificationModule } from '../notification/notification.module';
import { NotificationService } from '../notification/notification.service';
import { MetadataFetchModule } from '../metadata-fetch/metadata-fetch.module';
import { MetadataFetchService } from '../metadata-fetch/metadata-fetch.service';
import { MetadataHttpProviderService } from '../metadata-http-provider/metadata-http-provider.service';
import { MetadataPreferencesService } from '../metadata-preferences/metadata-preferences.service';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { UserModule } from '../user/user.module';
import { UserService } from '../user/user.service';
import { AwardRefreshService } from './awards/award-refresh.service';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverRefreshService } from './discover-refresh.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { RecommendationsModule } from './discover.module';
import { TasteSettingsService } from './tastes/taste-settings.service';
import { CriticPagesService } from './critics/critic-pages.service';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';
import { RedditBookReviewsService } from './threads/reddit-book-reviews.service';
import { HardcoverOpenService } from './reviews/hardcover-open.service';
import { SavedReviewsService } from './reviews/saved-reviews.service';
import { CandidateFillService } from './candidates/candidate-fill.service';
import { FeelWarmService } from './feel/feel-warm.service';
import { TastePicksService } from './picking/taste-picks.service';
import { MyReviewsService } from './my-reviews/my-reviews.service';
import { ReaderTastesService } from './tastes/reader-tastes.service';
import { ComingSoonService } from './releases/coming-soon.service';
import { AudibleSimilarClient } from './providers/audible-similar.client';
import { GoodreadsReviewsService } from './providers/goodreads-reviews.service';

@Module({ providers: [{ provide: UserService, useValue: { findByIdWithPermissions: vi.fn() } }], exports: [UserService] })
class StubUserModule {}

@Module({ providers: [AchievementEventsService], exports: [AchievementEventsService] })
class StubAchievementModule {}

@Module({ providers: [{ provide: BookRequestService, useValue: { checkAvailability: vi.fn() } }], exports: [BookRequestService] })
class StubBookRequestModule {}

@Module({ providers: [{ provide: LibraryService, useValue: { findAccessibleLibraryIds: vi.fn() } }], exports: [LibraryService] })
class StubLibraryModule {}

@Module({
  providers: [
    { provide: MetadataFetchService, useValue: { search: vi.fn() } },
    { provide: GoodreadsProvider, useValue: {} },
    { provide: AmazonProvider, useValue: {} },
    ProviderThrottleTracker,
    { provide: HardcoverClient, useValue: {} },
    { provide: AudibleDiscoveryService, useValue: {} },
  ],
  exports: [MetadataFetchService, AmazonProvider, GoodreadsProvider, ProviderThrottleTracker, HardcoverClient, AudibleDiscoveryService],
})
class StubMetadataFetchModule {}

@Module({ providers: [{ provide: NotificationService, useValue: {} }], exports: [NotificationService] })
class StubNotificationModule {}

@Module({ providers: [{ provide: MonitoredService, useValue: {} }], exports: [MonitoredService] })
class StubMonitoredModule {}

describe('RecommendationsModule', () => {
  it('boots with a stub DB and wires the persistent cache into the title service', async () => {
    const execute = vi.fn<(statement: SQL) => Promise<{ rows: { name: string }[] }>>().mockResolvedValue({ rows: [] });
    const transaction = (run: (db: { execute: typeof execute }) => Promise<unknown>) => run({ execute });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [appConfig, storageConfig] }), RecommendationsModule],
    })
      .overrideModule(AchievementModule)
      .useModule(StubAchievementModule)
      .overrideModule(BookRequestModule)
      .useModule(StubBookRequestModule)
      .overrideModule(UserModule)
      .useModule(StubUserModule)
      .overrideModule(LibraryModule)
      .useModule(StubLibraryModule)
      .overrideModule(MetadataFetchModule)
      .useModule(StubMetadataFetchModule)
      .overrideModule(MonitoredModule)
      .useModule(StubMonitoredModule)
      .overrideModule(NotificationModule)
      .useModule(StubNotificationModule)
      .overrideProvider(DB)
      .useValue({ execute, transaction })
      .compile();
    try {
      vi.spyOn(module.get(ProviderConfigService), 'onModuleInit').mockResolvedValue(undefined);
      vi.spyOn(module.get(MetadataHttpProviderService), 'onModuleInit').mockResolvedValue(undefined);
      vi.spyOn(module.get(MetadataPreferencesService), 'onApplicationBootstrap').mockResolvedValue(undefined);
      vi.spyOn(module.get(AiConnectionService), 'onApplicationBootstrap').mockResolvedValue(undefined);
      await module.init();
      expect(module.get(GoodreadsProvider)).toHaveProperty('onBookPage', expect.any(Function));
      expect(module.get(RedditBookReviewsService)).toHaveProperty('onLookupFailed', expect.any(Function));
      expect(module.get(AmazonProvider)).toHaveProperty('onReviewSummary', expect.any(Function));
      expect(module.get(ComingSoonService)).toBeInstanceOf(ComingSoonService);
      expect(module.get(DiscoverOpinionsService)).toBeInstanceOf(DiscoverOpinionsService);
      expect(module.get(SavedReviewsService)).toBeInstanceOf(SavedReviewsService);
      expect((module.get(DiscoverOpinionsService) as unknown as { savedReviews?: unknown }).savedReviews).toBeInstanceOf(SavedReviewsService);
      expect((module.get(DiscoverOpinionsService) as unknown as { hardcoverOpen?: unknown }).hardcoverOpen).toBeInstanceOf(HardcoverOpenService);
      expect(module.get(DiscoverBuilderService)).toBeInstanceOf(DiscoverBuilderService);
      expect((module.get(DiscoverBuilderService) as unknown as { tastes?: unknown }).tastes).toBeInstanceOf(ReaderTastesService);
      expect((module.get(DiscoverBuilderService) as unknown as { tastePicks?: unknown }).tastePicks).toBeInstanceOf(TastePicksService);
      expect((module.get(FeelWarmService) as unknown as { candidates?: unknown }).candidates).toBeInstanceOf(CandidateFillService);
      expect((module.get(FeelWarmService) as unknown as { myReviews?: unknown }).myReviews).toBeInstanceOf(MyReviewsService);
      expect(module.get(CriticPagesService)).toBeInstanceOf(CriticPagesService);
      expect(module.get(GoodreadsReviewsService)).toBeInstanceOf(GoodreadsReviewsService);
      const { options } = module.get(GoodreadsReviewsService) as unknown as { options: { background: () => Promise<boolean> } };
      const model = vi.spyOn(module.get(TasteSettingsService), 'matchModel').mockResolvedValue({ connectionId: 1, model: 'embed' } as never);
      await expect(options.background()).resolves.toBe(true);
      model.mockResolvedValue(null);
      await expect(options.background()).resolves.toBe(false);
      model.mockRejectedValue(new Error('unreadable'));
      await expect(options.background()).resolves.toBe(false);
      expect(module.get(DiscoverRefreshService)).toBeInstanceOf(DiscoverRefreshService);
      expect(module.get(DiscoverOwnershipService)).toBeInstanceOf(DiscoverOwnershipService);
      expect(module.get(AwardRefreshService)).toBeInstanceOf(AwardRefreshService);
      const statements = execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query));
      expect(statements[0].sql).toContain('pg_advisory_xact_lock');
      expect(statements[1].params).toEqual([
        'discover_provider_cache',
        'discover_user_state',
        'discover_dismissals',
        'discover_browse_settings',
        'discover_awards',
        'discover_award_years',
        'discover_lists',
        'discover_list_budget',
        'discover_reddit_reads',
        'discover_tier_import',
        'discover_tier_series',
        'discover_tier_ratings',
        'discover_exposures',
        'discover_likes',
        'discover_latest_seen',
        'discover_latest_state',
        'discover_latest_opens',
        'discover_saved_books',
        'discover_saved_lists',
        'discover_tastes',
        'discover_my_review_settings',
        'discover_my_reviews',
      ]);
      expect(statements.slice(2).filter(({ sql }) => sql.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(22);

      const cached = vi.spyOn(module.get(DiscoverStoreRepository), 'get').mockResolvedValue([]);
      const fetch = vi.spyOn(module.get(AudibleSimilarClient), 'similar').mockRejectedValue(new Error('Unexpected provider request'));
      await expect(module.get(DiscoverTitlesService).similarTo('B012345678', 'com')).resolves.toEqual([]);
      expect(cached).toHaveBeenCalledWith('similar', 'com', 'B012345678@3');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
});
