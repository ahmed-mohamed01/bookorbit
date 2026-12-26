import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { CommonModule } from '../../common/common.module';
import { DbModule } from '../../db/db.module';
import { AchievementModule } from '../achievement/achievement.module';
import { AiModule } from '../ai/ai.module';
import { BookRequestModule } from '../book-request/book-request.module';
import { LibraryModule } from '../library/library.module';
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
import { GoodreadsBudget } from './lists/goodreads-budget';
import { GoodreadsPagesClient } from './lists/goodreads-pages.client';
import { GoodreadsRobots } from './lists/goodreads-robots';
import { GuardianClient } from './lists/guardian.client';
import { HardcoverListsClient } from './lists/hardcover-lists.client';
import { ListRefreshService } from './lists/list-refresh.service';
import { ListStoreRepository } from './lists/list-store.repository';
import { discoverListsConfig } from './lists/list.config';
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
import { GoodreadsSimilarClient, GoodreadsSimilarService } from './providers/goodreads-similar.client';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';
import { OpinionsSummaryService } from './opinions/opinions-summary.service';
import { AudibleOpinionsService } from './opinions/audible-opinions.service';
import { NprWriteupsService } from './opinions/npr-writeups.service';
import { OpinionWarmRepository } from './opinions/opinion-warm.repository';
import { OpinionWarmService } from './opinions/opinion-warm.service';
import { DiscoverSchemaBootstrap } from './schema/discover-schema-bootstrap';

@Module({
  imports: [
    ConfigModule.forFeature(discoverListsConfig),
    AiModule,
    DbModule,
    AchievementModule,
    BookRequestModule,
    CommonModule,
    LibraryModule,
    MetadataFetchModule,
    MetadataPreferencesModule,
  ],
  controllers: [RecommendationsController],
  providers: [
    RecommendationsService,
    BrowseSettingsRepository,
    DiscoverBrowseService,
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
      provide: GoodreadsSimilarService,
      inject: [DiscoverStoreRepository, ListStoreRepository, GoodreadsBudget, GoodreadsRobots],
      useFactory: (cache: DiscoverStoreRepository, lists: ListStoreRepository, budget: GoodreadsBudget, robots: GoodreadsRobots) =>
        new GoodreadsSimilarService(cache, new GoodreadsSimilarClient(budget, robots), () => lists.goodreadsEnabled(undefined, true)),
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
      inject: [AudibleSimilarClient, DiscoverStoreRepository],
      useFactory: (client: AudibleSimilarClient, store: DiscoverStoreRepository) => new DiscoverTitlesService(client, store),
    },
  ],
})
export class RecommendationsModule {}
