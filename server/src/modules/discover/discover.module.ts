import { Module } from '@nestjs/common';

import { CommonModule } from '../../common/common.module';
import { DbModule } from '../../db/db.module';
import { AchievementModule } from '../achievement/achievement.module';
import { BookRequestModule } from '../book-request/book-request.module';
import { LibraryModule } from '../library/library.module';
import { MetadataFetchModule } from '../metadata-fetch/metadata-fetch.module';
import { MetadataPreferencesModule } from '../metadata-preferences/metadata-preferences.module';
import { AwardMatcherService } from './awards/award-matcher.service';
import { AwardRefreshService } from './awards/award-refresh.service';
import { AwardStoreRepository } from './awards/award-store.repository';
import { WikipediaClient } from './awards/wikipedia.client';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverOwnershipRepository } from './discover-ownership.repository';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverRefreshService } from './discover-refresh.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { DiscoverController } from './discover.controller';
import { DiscoverService } from './discover.service';
import { AudibleSimilarClient } from './providers/audible-similar.client';
import { DiscoverSchemaBootstrap } from './schema/discover-schema-bootstrap';

@Module({
  imports: [DbModule, AchievementModule, BookRequestModule, CommonModule, LibraryModule, MetadataFetchModule, MetadataPreferencesModule],
  controllers: [DiscoverController],
  providers: [
    DiscoverService,
    DiscoverSchemaBootstrap,
    DiscoverStoreRepository,
    DiscoverReadingRepository,
    DiscoverBuilderService,
    DiscoverRefreshService,
    DiscoverOwnershipRepository,
    DiscoverOwnershipService,
    AudibleSimilarClient,
    WikipediaClient,
    AwardMatcherService,
    AwardStoreRepository,
    AwardRefreshService,
    {
      provide: DiscoverTitlesService,
      inject: [AudibleSimilarClient, DiscoverStoreRepository],
      useFactory: (client: AudibleSimilarClient, store: DiscoverStoreRepository) => new DiscoverTitlesService(client, store),
    },
  ],
})
export class DiscoverModule {}
