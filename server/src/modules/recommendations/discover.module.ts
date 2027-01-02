import { ReaderStateRepository } from './reader-state/reader-state.repository';
import { ReaderStateService } from './reader-state/reader-state.service';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { CommonModule } from '../../common/common.module';
import { DbModule } from '../../db/db.module';
import { AchievementModule } from '../achievement/achievement.module';
import { AiModule } from '../ai/ai.module';
import { AiHttpService } from '../ai/ai-network';
import { BookRequestModule } from '../book-request/book-request.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { MonitoredModule } from '../monitored/monitored.module';
import { ComingSoonService } from './releases/coming-soon.service';
import { UserModule } from '../user/user.module';
import { TodaysPickService } from './todays-pick';
import { LibraryModule } from '../library/library.module';
import { ProviderThrottleTracker } from '../metadata-fetch/provider-throttle.tracker';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { GoodreadsProvider } from '../metadata-fetch/providers/goodreads/goodreads.provider';
import { MetadataFetchModule } from '../metadata-fetch/metadata-fetch.module';
import { MetadataPreferencesModule } from '../metadata-preferences/metadata-preferences.module';
import { AwardCatalogService } from './awards/award-catalog.service';
import { AwardMatcherService } from './awards/award-matcher.service';
import { DiscoverCoverCheck } from './pipeline/cover-check';
import { AwardMentionsService } from './awards/award-mentions.service';
import { LibraryAwardsService } from './awards/library-awards.service';
import { AwardRefreshService } from './awards/award-refresh.service';
import { AwardStoreRepository } from './awards/award-store.repository';
import { WikipediaClient } from './awards/wikipedia.client';
import { BrowseSettingsRepository } from './browse/browse-settings.repository';
import { DiscoverBrowseService } from './browse/discover-browse.service';
import { DiscoverLearningRepository } from './discover-learning.repository';
import { LatestFeedService } from './latest/latest-feed.service';
import { LatestStateRepository } from './latest/latest-state.repository';
import { GoodreadsBudget } from './lists/goodreads-budget';
import { GoodreadsPagesClient } from './lists/goodreads-pages.client';
import { GoodreadsRobots } from './lists/goodreads-robots';
import { GuardianClient } from './lists/guardian.client';
import { HardcoverListsClient } from './lists/hardcover-lists.client';
import { ListRefreshService } from './lists/list-refresh.service';
import { ListStoreRepository } from './lists/list-store.repository';
import { discoverListsConfig } from './lists/list.config';
import { CriticPagesService } from './critics/critic-pages.service';
import { CRITIC_SITES } from './critics/critic-site';
import { CRITIC_SITE_CONFIGS } from './critics/critic-sites';
import { WebListReader } from './web/web-list.extractor';
import { WebListsService } from './web/web-lists.service';
import { WebPageFetcher } from './web/web-page.fetcher';
import { SearxngSearchClient } from './web/web-search.client';
import { NprClient } from './lists/npr.client';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverOwnershipRepository } from './discover-ownership.repository';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverRefreshService } from './discover-refresh.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { RecommendationsController } from './discover.controller';
import { RecommendationsService } from './discover.service';
import { AudibleSimilarClient } from './providers/audible-similar.client';
import { AmazonSummarySaverService } from './providers/amazon-summary-saver.service';
import { GoodreadsPageSaverService } from './providers/goodreads-page-saver.service';
import { GoodreadsReaderListsService } from './providers/goodreads-reader-lists.service';
import { GoodreadsReviewsService } from './providers/goodreads-reviews.service';
import { GoodreadsSimilarClient, GoodreadsSimilarService } from './providers/goodreads-similar.client';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';
import { OpinionsSummaryService } from './opinions/opinions-summary.service';
import { AudibleOpinionsService } from './opinions/audible-opinions.service';
import { NprWriteupsService } from './opinions/npr-writeups.service';
import { OpinionWarmRepository } from './opinions/opinion-warm.repository';
import { OpinionWarmService } from './opinions/opinion-warm.service';
import { SavedReviewsService } from './reviews/saved-reviews.service';
import { HardcoverOpenService } from './reviews/hardcover-open.service';
import { DiscoverSchemaBootstrap } from './schema/discover-schema-bootstrap';
import { DiscoverAiClient } from './discover-ai.client';
import { FeelAiService } from './feel/feel-ai.service';
import { FeelWarmService } from './feel/feel-warm.service';
import { FeelService } from './feel/feel.service';
import { HardcoverFeelClient } from './feel/hardcover-feel.client';
import { RecordSourcesService } from './feel/record-sources.service';
import { BookVectorsService } from './tastes/book-vectors.service';
import { CommonnessService } from './tastes/commonness.service';
import { MyReviewAiService } from './my-reviews/my-review-ai.service';
import { MyReviewsRepository } from './my-reviews/my-reviews.repository';
import { MyReviewsService } from './my-reviews/my-reviews.service';
import { MatchModelClient } from './tastes/match-model.client';
import { TastePicksService } from './picking/taste-picks.service';
import { ReaderTastesService } from './tastes/reader-tastes.service';
import { CandidateFillService } from './candidates/candidate-fill.service';
import { LibraryBooksRepository } from './candidates/library-books.repository';
import { LibraryListsService } from './candidates/library-lists.service';
import { ReadyBuildsService } from './candidates/ready-builds.service';
import { CandidateTitles } from './candidates/candidate-titles.service';
import { TasteNamesService } from './tastes/taste-names.service';
import { TasteStoreRepository } from './tastes/taste-store.repository';
import { ReviewFetchSettingsService } from './reviews/review-fetch-settings.service';
import { RedditLookupFailuresService } from './reviews/reddit-lookup-failures.service';
import { NotificationModule } from '../notification/notification.module';
import { ReviewFetchStatusService } from './reviews/review-fetch-status.service';
import { ReviewWantedRepository } from './reviews/review-wanted.repository';
import { TasteModelsService } from './tastes/taste-models.service';
import { TasteSettingsService } from './tastes/taste-settings.service';
import { RedditBookReviewsService } from './threads/reddit-book-reviews.service';
import { RedditReadsRepository } from './threads/reddit-reads.repository';
import { RedditClient } from './threads/reddit.client';
import { TierAdminController } from './tiers/tier-admin.controller';
import { TierImportService } from './tiers/tier-import.service';
import { TierStoreRepository } from './tiers/tier-store.repository';
import { TierSuggestionsService } from './tiers/tier-suggestions.service';
import { RedditRowsService } from './threads/reddit-rows.service';
import { RedditThreadsService } from './threads/reddit-threads.service';

@Module({
  imports: [
    ConfigModule.forFeature(discoverListsConfig),
    AiModule,
    AppSettingsModule,
    MonitoredModule,
    DbModule,
    AchievementModule,
    BookRequestModule,
    CommonModule,
    LibraryModule,
    UserModule,
    MetadataFetchModule,
    MetadataPreferencesModule,
    NotificationModule,
  ],
  controllers: [RecommendationsController, TierAdminController],
  providers: [
    RecommendationsService,
    TierImportService,
    TierStoreRepository,
    TierSuggestionsService,
    ComingSoonService,
    ReaderStateRepository,
    ReaderStateService,
    TodaysPickService,
    BrowseSettingsRepository,
    DiscoverBrowseService,
    LatestFeedService,
    LatestStateRepository,
    WebListsService,
    WebPageFetcher,
    SearxngSearchClient,
    WebListReader,
    { provide: CRITIC_SITES, useValue: CRITIC_SITE_CONFIGS },
    CriticPagesService,
    DiscoverAiClient,
    GoodreadsPageSaverService,
    AmazonSummarySaverService,
    SavedReviewsService,
    DiscoverOpinionsService,
    OpinionsSummaryService,
    AudibleOpinionsService,
    DiscoverLearningRepository,
    ListStoreRepository,
    ListRefreshService,
    GuardianClient,
    HardcoverListsClient,
    NprClient,
    NprWriteupsService,
    OpinionWarmRepository,
    OpinionWarmService,
    HardcoverFeelClient,
    FeelAiService,
    RecordSourcesService,
    HardcoverOpenService,
    FeelService,
    FeelWarmService,
    CandidateTitles,
    CandidateFillService,
    MyReviewAiService,
    MyReviewsRepository,
    MyReviewsService,
    LibraryBooksRepository,
    LibraryListsService,
    ReadyBuildsService,
    TasteSettingsService,
    TasteModelsService,
    ReviewFetchSettingsService,
    ReviewFetchStatusService,
    RedditLookupFailuresService,
    ReviewWantedRepository,
    AiHttpService,
    MatchModelClient,
    BookVectorsService,
    CommonnessService,
    TasteNamesService,
    TasteStoreRepository,
    ReaderTastesService,
    TastePicksService,
    RedditBookReviewsService,
    RedditReadsRepository,
    RedditClient,
    RedditThreadsService,
    RedditRowsService,
    {
      provide: GoodreadsBudget,
      inject: [ListStoreRepository],
      useFactory: (store: ListStoreRepository) => new GoodreadsBudget(undefined, undefined, store),
    },
    {
      provide: GoodreadsRobots,
      inject: [GoodreadsBudget],
      useFactory: (budget: GoodreadsBudget) => new GoodreadsRobots(budget),
    },
    {
      provide: GoodreadsPagesClient,
      inject: [GoodreadsProvider, GoodreadsBudget, GoodreadsRobots],
      useFactory: (provider: GoodreadsProvider, budget: GoodreadsBudget, robots: GoodreadsRobots) =>
        new GoodreadsPagesClient(provider, budget, robots),
    },
    {
      provide: GoodreadsSimilarClient,
      inject: [GoodreadsBudget, GoodreadsRobots],
      useFactory: (budget: GoodreadsBudget, robots: GoodreadsRobots) => new GoodreadsSimilarClient(budget, robots),
    },
    {
      provide: GoodreadsSimilarService,
      inject: [DiscoverStoreRepository, ListStoreRepository, GoodreadsSimilarClient],
      useFactory: (cache: DiscoverStoreRepository, lists: ListStoreRepository, client: GoodreadsSimilarClient) =>
        new GoodreadsSimilarService(cache, client, () => lists.goodreadsEnabled(undefined, true)),
    },
    {
      provide: GoodreadsReviewsService,
      inject: [
        DiscoverStoreRepository,
        GoodreadsSimilarClient,
        ProviderThrottleTracker,
        ProviderConfigService,
        TasteSettingsService,
        ReviewWantedRepository,
        ReviewFetchSettingsService,
      ],
      useFactory: (
        cache: DiscoverStoreRepository,
        client: GoodreadsSimilarClient,
        throttle: ProviderThrottleTracker,
        providers: ProviderConfigService,
        tastes: TasteSettingsService,
        wanted: ReviewWantedRepository,
        settings: ReviewFetchSettingsService,
      ) =>
        new GoodreadsReviewsService(cache, client, throttle, {
          enabled: async () => (await providers.getConfig()).goodreads.enabled,
          on: async () => (await settings.read()).goodreadsReviews,
          background: async () => (await tastes.matchModel().catch(() => null)) !== null,
          wanted,
          metadataBusy: () => wanted.metadataBusy(),
          lastMetadataPage: () => wanted.lastMetadataPage(),
          listId: (work) => wanted.listId(work),
        }),
    },
    {
      provide: GoodreadsReaderListsService,
      inject: [DiscoverStoreRepository, ListStoreRepository, GoodreadsBudget, GoodreadsRobots],
      useFactory: (cache: DiscoverStoreRepository, lists: ListStoreRepository, budget: GoodreadsBudget, robots: GoodreadsRobots) =>
        new GoodreadsReaderListsService(cache, new GoodreadsSimilarClient(budget, robots), () => lists.goodreadsEnabled(undefined, true)),
    },
    DiscoverSchemaBootstrap,
    DiscoverStoreRepository,
    DiscoverReadingRepository,
    DiscoverBuilderService,
    DiscoverRefreshService,
    DiscoverOwnershipRepository,
    DiscoverOwnershipService,
    LibraryAwardsService,
    AudibleSimilarClient,
    WikipediaClient,
    AwardMatcherService,
    DiscoverCoverCheck,
    AwardMentionsService,
    AwardCatalogService,
    AwardStoreRepository,
    AwardRefreshService,
    {
      provide: DiscoverTitlesService,
      inject: [AudibleSimilarClient, DiscoverStoreRepository, TasteSettingsService],
      useFactory: (client: AudibleSimilarClient, store: DiscoverStoreRepository, tastes: TasteSettingsService) =>
        new DiscoverTitlesService(client, store, async () => (await tastes.matchModel().catch(() => null)) !== null),
    },
  ],
})
export class RecommendationsModule {}
