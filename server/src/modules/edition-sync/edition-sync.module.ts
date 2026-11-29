import { Global, Module } from '@nestjs/common';

import { CommonModule } from '../../common/common.module';
import { AchievementModule } from '../achievement/achievement.module';
import { AudiobookChaptersModule } from '../audiobook-chapters/audiobook-chapters.module';
import { BookConsolidationModule } from '../book-consolidation/book-consolidation.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { BookModule } from '../book/book.module';
import { JobsModule } from '../jobs/jobs.module';
import { OVERLAY_SOURCE_RESOLVER } from '../book/overlay-source-provider';
import { LibraryModule } from '../library/library.module';
import { PathModule } from '../path/path.module';
import { EPUB_DOM_SOURCE_RESOLVER } from '../position-converter/epub-dom-source-provider';
import { READ_ALOUD_HOOKS } from '../read-aloud/read-aloud-hooks';
import { ReadAloudModule } from '../read-aloud/read-aloud.module';
import { ReadingAlignmentModule } from '../reading-alignment/reading-alignment.module';
import { ScannerModule } from '../scanner/scanner.module';
import { UserModule } from '../user/user.module';
import { EditionSyncBookConsolidationParticipant } from './edition-sync-book-consolidation.participant';
import { EditionSyncBookListService } from './edition-sync-book-list.service';
import { EditionSyncBookStateService } from './edition-sync-book-state.service';
import { EditionSyncFallbackService } from './edition-sync-fallback.service';
import { EditionSyncIndexStoreService } from './edition-sync-index-store.service';
import { EditionSyncIndexerService } from './edition-sync-indexer.service';
import { EditionSyncJobPageRepository } from './edition-sync-job-page.repository';
import { EditionSyncJobSource } from './edition-sync-job-source';
import { EditionSyncOverlaySourceService } from './edition-sync-overlay-source.service';
import { EditionSyncQueueService } from './edition-sync-queue.service';
import { EditionSyncReadAloudHooksService } from './edition-sync-read-aloud-hooks.service';
import { EditionSyncSchedulerService } from './edition-sync-scheduler.service';
import { EditionSyncSchemaBootstrapService } from './edition-sync-schema-bootstrap.service';
import { EditionSyncSettingsService } from './edition-sync-settings.service';
import { EditionSyncController } from './edition-sync.controller';
import { EditionSyncRepository } from './edition-sync.repository';

// Global so the read-aloud, progress-sync and EPUB DOM seams resolve where upstream builds those
// services. Unregistered, every seam falls back to its no-op default.
@Global()
@Module({
  imports: [
    AchievementModule,
    AudiobookChaptersModule,
    BookConsolidationModule,
    BookCoverStoreModule,
    BookModule,
    CommonModule,
    JobsModule,
    LibraryModule,
    PathModule,
    ReadAloudModule,
    ReadingAlignmentModule,
    ScannerModule,
    UserModule,
  ],
  controllers: [EditionSyncController],
  providers: [
    EditionSyncBookConsolidationParticipant,
    EditionSyncRepository,
    EditionSyncSchemaBootstrapService,
    EditionSyncSettingsService,
    EditionSyncBookStateService,
    EditionSyncBookListService,
    EditionSyncIndexStoreService,
    EditionSyncQueueService,
    EditionSyncIndexerService,
    EditionSyncSchedulerService,
    EditionSyncReadAloudHooksService,
    EditionSyncOverlaySourceService,
    EditionSyncFallbackService,
    EditionSyncJobPageRepository,
    EditionSyncJobSource,
    { provide: READ_ALOUD_HOOKS, useExisting: EditionSyncReadAloudHooksService },
    { provide: OVERLAY_SOURCE_RESOLVER, useExisting: EditionSyncOverlaySourceService },
    { provide: EPUB_DOM_SOURCE_RESOLVER, useExisting: EditionSyncOverlaySourceService },
  ],
  exports: [READ_ALOUD_HOOKS, OVERLAY_SOURCE_RESOLVER, EPUB_DOM_SOURCE_RESOLVER, EditionSyncFallbackService],
})
export class EditionSyncModule {}
