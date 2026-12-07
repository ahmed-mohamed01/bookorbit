import { randomUUID } from 'crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';
import type { EditionSyncClearUnusedResult } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { JobChangesService } from '../jobs/job-changes.service';
import { ReadAloudWorkspace } from '../read-aloud/read-aloud-workspace.service';
import { EDITION_SYNC_CLEAR_BATCH_SIZE, EDITION_SYNC_FILE_CHANGE_REASONS } from './edition-sync.constants';
import { EditionSyncIndexStoreService } from './edition-sync-index-store.service';
import { EditionSyncOverlaySourceService } from './edition-sync-overlay-source.service';
import { refreshReadAloudJobHashes } from './edition-sync-read-aloud-hashes';
import { checkEditionSyncSources } from './edition-sync-source-check';
import type { EditionSyncClaim } from './edition-sync.types';
import { EditionSyncRepository } from './edition-sync.repository';

/** Rows whose earlier worker job folder may still hold cached stages worth resuming from. */
const RESUMABLE_STATUSES = new Set(['stale', 'failed']);

/** Picks the next wanted book, checks indexes against the current files and clears unused ones. */
@Injectable()
export class EditionSyncQueueService {
  private readonly logger = new Logger(EditionSyncQueueService.name);

  constructor(
    private readonly repo: EditionSyncRepository,
    private readonly indexStore: EditionSyncIndexStoreService,
    private readonly workspace: ReadAloudWorkspace,
    private readonly overlaySource: EditionSyncOverlaySourceService,
    @Optional() private readonly jobChanges?: JobChangesService,
  ) {}

  /**
   * Marks the next book `running` and returns it; pinned books only when `pinnedOnly`. Reuses the
   * previous worker job id while its folder exists, so the worker resumes from its cached stages.
   * Returns 'contended' if all claim attempts lost a race.
   */
  async claimNext(options: { pinnedOnly: boolean; excludeBookIds?: readonly number[] }): Promise<EditionSyncClaim | 'contended' | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = await this.repo.findNextQueuedBook(options);
      if (!next) return null;
      const claim = await this.claimBook(next, options);
      if (claim) return claim;
    }
    return 'contended';
  }

  private async claimBook(
    next: { bookId: number; pinned: boolean },
    options: { pinnedOnly: boolean; excludeBookIds?: readonly number[] },
  ): Promise<EditionSyncClaim | null> {
    const existing = await this.repo.findIndexRow(next.bookId);
    const filesChanged =
      !!existing &&
      (EDITION_SYNC_FILE_CHANGE_REASONS.includes(existing.invalidatedReason ?? '') ||
        (!!existing.filesChangedAt && (!existing.lastAttemptAt || existing.filesChangedAt > existing.lastAttemptAt)));
    if (filesChanged && existing?.workerJobId) await this.workspace.remove(existing.workerJobId);
    const resumable =
      !filesChanged && existing?.workerJobId && RESUMABLE_STATUSES.has(existing.status) && (await this.hasWorkFolder(existing.workerJobId));
    const workerJobId = resumable && existing?.workerJobId ? existing.workerJobId : randomUUID();
    const claimed = await this.repo.claimIndexRow(next.bookId, workerJobId, new Date(), existing?.filesChangedAt ?? null, options);
    if (!claimed) return null;
    this.overlaySource.invalidateBook(next.bookId);
    this.changed();
    return { bookId: next.bookId, workerJobId, pinned: next.pinned };
  }

  /** Checks a ready index, deferring covered changes within the tick budget and retrying concurrent writes. */
  async ensureValid(bookId: number, budget = { deadline: 0 }): Promise<boolean> {
    const started = Date.now();
    const row = await this.repo.findIndexRow(bookId);
    if (row?.status !== 'ready') return false;
    const verification = await checkEditionSyncSources(this.repo, bookId, row);
    if (verification.valid) {
      if (row.invalidatedAt) await this.repo.clearRecheck(bookId);
      await refreshReadAloudJobHashes(this.repo, this.logger, bookId, row.provenance);
      return true;
    }
    if (row.provenance && verification.canCheckContent) {
      if (Date.now() >= budget.deadline) {
        await this.repo.flagRecheck(bookId);
        this.overlaySource.invalidateBook(bookId);
        return false;
      }
      const outcome = await this.indexStore.checkContent(bookId, row.provenance);
      if (outcome === 'retry') {
        await this.repo.flagRecheck(bookId, true);
        this.overlaySource.invalidateBook(bookId);
        return false;
      }
      if (outcome === 'metadata_only') {
        this.overlaySource.invalidateBook(bookId);
        const rereadAt = Date.now();
        const refreshed = await this.repo.findIndexRow(bookId).catch((error: unknown) => {
          this.logger.warn(
            `[edition_sync.refresh_read_aloud_hashes] [fail] bookId=${bookId} durationMs=${Date.now() - rereadAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - index reread failed, read-aloud job hashes not refreshed`,
          );
          return null;
        });
        await refreshReadAloudJobHashes(this.repo, this.logger, bookId, refreshed?.status === 'ready' ? refreshed.provenance : null);
        return true;
      }
    }
    const stale = await this.repo.markStale(bookId, verification.reason, row.provenance ?? undefined);
    this.overlaySource.invalidateBook(bookId);
    if (stale) this.changed();
    this.logger.log(
      `[edition_sync.invalidate] [end] bookId=${bookId} durationMs=${Date.now() - started} reason=${verification.reason} stale=${stale} - timing index invalidation completed`,
    );
    return false;
  }

  /**
   * Deletes every index no user wants (ready, failed or stale rows; failed rows hold no file but lose
   * their Whisper fallback). Batches advance by book id, so a row that fails to delete is skipped.
   */
  async clearUnused(): Promise<EditionSyncClearUnusedResult> {
    const event = 'edition_sync.clear_unused';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] batchSize=${EDITION_SYNC_CLEAR_BATCH_SIZE} - clearing unused timing data`);
    let deleted = 0;
    let freedBytes = 0;
    let failed = 0;
    let afterBookId = 0;
    try {
      for (;;) {
        const batch = await this.repo.findUnused(EDITION_SYNC_CLEAR_BATCH_SIZE, afterBookId);
        for (const row of batch) {
          afterBookId = row.bookId;
          try {
            const removeRow = async () => {
              const removed = await this.repo.deleteUnusedIndexRow(row.bookId, { status: row.status, indexPath: row.indexPath });
              if (removed) this.overlaySource.invalidateBook(row.bookId);
              return removed;
            };
            const bytes = row.indexPath
              ? await this.indexStore.removeIndexFile(row.bookId, row.indexPath, removeRow)
              : (await removeRow())
                ? 0
                : null;
            if (bytes === null) {
              this.logger.log(
                `[${event}] [end] bookId=${row.bookId} durationMs=${Date.now() - startedAt} skipped=row_changed - timing data retained`,
              );
              continue;
            }
            freedBytes += bytes;
            deleted++;
          } catch (err) {
            failed++;
            const errorClass = err instanceof Error ? err.name : 'Error';
            this.logger.warn(
              `[${event}] [fail] bookId=${row.bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - timing data not cleared`,
            );
          }
        }
        if (batch.length < EDITION_SYNC_CLEAR_BATCH_SIZE) break;
      }
      if (deleted > 0) this.changed();
      this.logger.log(
        `[${event}] [end] durationMs=${Date.now() - startedAt} deleted=${deleted} failed=${failed} freedBytes=${freedBytes} - unused timing data cleared`,
      );
      return { deleted, freedBytes };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      this.logger.error(
        `[${event}] [fail] durationMs=${Date.now() - startedAt} deleted=${deleted} errorClass=${errorClass} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - clearing unused timing data failed`,
      );
      throw err;
    }
  }

  private changed(): void {
    this.jobChanges?.notify({ type: 'edition-sync', ownerId: null, state: true });
  }

  private async hasWorkFolder(workerJobId: string): Promise<boolean> {
    const stats = await this.workspace.inspect(workerJobId, this.workspace.dir(workerJobId));
    return stats?.isDirectory() === true;
  }
}
