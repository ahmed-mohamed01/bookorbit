import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { appConfig } from '../../config/config';
import { DB } from '../../db';
import { AchievementEventsService } from '../achievement/achievement-events.service';
import { AchievementModule } from '../achievement/achievement.module';
import { BookRequestModule } from '../book-request/book-request.module';
import { BookRequestService } from '../book-request/book-request.service';
import { LibraryModule } from '../library/library.module';
import { LibraryService } from '../library/library.service';
import { MetadataFetchModule } from '../metadata-fetch/metadata-fetch.module';
import { MetadataFetchService } from '../metadata-fetch/metadata-fetch.service';
import { MetadataHttpProviderService } from '../metadata-http-provider/metadata-http-provider.service';
import { MetadataPreferencesService } from '../metadata-preferences/metadata-preferences.service';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { AwardRefreshService } from './awards/award-refresh.service';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverRefreshService } from './discover-refresh.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { DiscoverModule } from './discover.module';
import { AudibleSimilarClient } from './providers/audible-similar.client';

@Module({ providers: [AchievementEventsService], exports: [AchievementEventsService] })
class StubAchievementModule {}

@Module({ providers: [{ provide: BookRequestService, useValue: { checkAvailability: vi.fn() } }], exports: [BookRequestService] })
class StubBookRequestModule {}

@Module({ providers: [{ provide: LibraryService, useValue: { findAccessibleLibraryIds: vi.fn() } }], exports: [LibraryService] })
class StubLibraryModule {}

@Module({ providers: [{ provide: MetadataFetchService, useValue: { search: vi.fn() } }], exports: [MetadataFetchService] })
class StubMetadataFetchModule {}

describe('DiscoverModule', () => {
  it('boots with a stub DB and wires the persistent cache into the title service', async () => {
    const execute = vi.fn<(statement: SQL) => Promise<{ rows: { name: string }[] }>>().mockResolvedValue({ rows: [] });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [appConfig] }), DiscoverModule],
    })
      .overrideModule(AchievementModule)
      .useModule(StubAchievementModule)
      .overrideModule(BookRequestModule)
      .useModule(StubBookRequestModule)
      .overrideModule(LibraryModule)
      .useModule(StubLibraryModule)
      .overrideModule(MetadataFetchModule)
      .useModule(StubMetadataFetchModule)
      .overrideProvider(DB)
      .useValue({ execute })
      .compile();
    try {
      vi.spyOn(module.get(ProviderConfigService), 'onModuleInit').mockResolvedValue(undefined);
      vi.spyOn(module.get(MetadataHttpProviderService), 'onModuleInit').mockResolvedValue(undefined);
      vi.spyOn(module.get(MetadataPreferencesService), 'onApplicationBootstrap').mockResolvedValue(undefined);
      await module.init();
      expect(module.get(DiscoverBuilderService)).toBeInstanceOf(DiscoverBuilderService);
      expect(module.get(DiscoverRefreshService)).toBeInstanceOf(DiscoverRefreshService);
      expect(module.get(DiscoverOwnershipService)).toBeInstanceOf(DiscoverOwnershipService);
      expect(module.get(AwardRefreshService)).toBeInstanceOf(AwardRefreshService);
      const statements = execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query));
      expect(statements[0].params).toEqual(['discover_provider_cache', 'discover_user_state', 'discover_dismissals', 'discover_awards']);
      expect(statements.slice(1).filter(({ sql }) => sql.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(4);

      const cached = vi.spyOn(module.get(DiscoverStoreRepository), 'get').mockResolvedValue([]);
      const fetch = vi.spyOn(module.get(AudibleSimilarClient), 'similar').mockRejectedValue(new Error('Unexpected provider request'));
      await expect(module.get(DiscoverTitlesService).similarTo('B012345678', 'com')).resolves.toEqual([]);
      expect(cached).toHaveBeenCalledWith('similar', 'com', 'B012345678');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
});
