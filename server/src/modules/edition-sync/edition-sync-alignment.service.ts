import { stat } from 'node:fs/promises';
import { Injectable, Logger } from '@nestjs/common';

import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { parseAlignmentReport } from '../read-aloud/read-aloud-report';
import { ReadAloudAlignmentService } from '../read-aloud-alignment/read-aloud-alignment.service';
import {
  EDITION_SYNC_ALIGNMENT_BATCH_SIZE,
  EDITION_SYNC_ALIGNMENT_BUDGET_MS,
  EDITION_SYNC_ALIGNMENT_MAX_ATTEMPTS,
  EDITION_SYNC_ALIGNMENT_RETRY_MS,
} from './edition-sync.constants';
import { checkEditionSyncSources } from './edition-sync-source-check';
import { EditionSyncIndexStoreService } from './edition-sync-index-store.service';
import { EditionSyncRepository } from './edition-sync.repository';
import type { EditionSyncBookFileRef, EditionSyncCaptureInput } from './edition-sync.types';
import type { EditionSyncAlignmentState, EditionSyncBookIndexRow } from './schema/edition-sync.schema';

/** `skipped`: the routine source check has yet to deal with the index. `unavailable`: its files cannot be reached. */
type BackfillOutcome = EditionSyncAlignmentState | 'skipped' | 'unavailable';

interface AlignmentSource {
  bookId: number;
  /** The EPUB the aligner made, as the worker left it or as the index keeps it without audio. */
  alignedEpubPath: string;
  indexPath: string;
  /** The files as aligned, audio in the order the job was given them. */
  sources: EditionSyncCaptureInput['sources'];
}

/** Saves upstream's read-aloud alignment from edition sync's work, so its read-along and position sync use it. */
@Injectable()
export class EditionSyncAlignmentService {
  private readonly logger = new Logger(EditionSyncAlignmentService.name);
  private backfilling = false;

  constructor(
    private readonly repo: EditionSyncRepository,
    private readonly store: EditionSyncIndexStoreService,
    private readonly alignments: ReadAloudAlignmentService,
    private readonly locks: FileLockService,
  ) {}

  /** Never throws: a failure leaves the index ready, and the backfill tries again. */
  async save(source: AlignmentSource): Promise<EditionSyncAlignmentState> {
    const started = Date.now();
    try {
      return await this.locks.withLock(bookOperationLockKey(source.bookId), () => this.saveAlignment(source));
    } catch (error) {
      this.logFailure(source.bookId, started, error);
      return 'failed';
    }
  }

  /** One bounded batch of ready indexes with no settled alignment, built from the index files. */
  async backfill(): Promise<void> {
    if (this.backfilling) return;
    this.backfilling = true;
    const started = Date.now();
    const counts: Record<BackfillOutcome, number> = {
      saved: 0,
      kept: 0,
      no_tracks: 0,
      unplaceable: 0,
      failed: 0,
      skipped: 0,
      unavailable: 0,
    };
    try {
      const bookIds = await this.repo.findAlignmentBackfill(
        EDITION_SYNC_ALIGNMENT_BATCH_SIZE,
        new Date(started - EDITION_SYNC_ALIGNMENT_RETRY_MS),
        EDITION_SYNC_ALIGNMENT_MAX_ATTEMPTS,
      );
      if (bookIds.length === 0) return;
      this.logger.log(`[edition_sync.alignment_backfill] [start] books=${bookIds.length} - saving alignments from indexes`);
      for (const bookId of bookIds) {
        if (Date.now() - started >= EDITION_SYNC_ALIGNMENT_BUDGET_MS) break;
        const outcome = await this.locks.withLock(bookOperationLockKey(bookId), () => this.backfillBook(bookId));
        counts[outcome]++;
        // Likely an unmounted share: the rest of the batch would fare no better.
        if (outcome === 'unavailable') break;
      }
      this.logger.log(
        `[edition_sync.alignment_backfill] [end] durationMs=${Date.now() - started} saved=${counts.saved} kept=${counts.kept} noTracks=${counts.no_tracks} unplaceable=${counts.unplaceable} failed=${counts.failed} skipped=${counts.skipped} unavailable=${counts.unavailable} - alignment batch completed`,
      );
    } catch (error) {
      this.logger.warn(
        `[edition_sync.alignment_backfill] [fail] durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - alignment batch failed`,
      );
    } finally {
      this.backfilling = false;
    }
  }

  /**
   * Runs under the book's lock, and only reads the index. Marking it stale or flagging it for a recheck
   * belongs to the routine source check: quick rebuild and the phone app need a ready index, and a file
   * that cannot be read right now says nothing about it.
   */
  private async backfillBook(bookId: number): Promise<BackfillOutcome> {
    const row = await this.repo.findIndexRow(bookId);
    if (row?.status !== 'ready' || !row.provenance || !row.indexedAt) return 'skipped';
    const started = Date.now();
    const alignmentAttemptedAt = new Date(started);
    let state: EditionSyncAlignmentState;
    try {
      const source = await this.readSource(bookId, row);
      if (typeof source === 'string') {
        // Only moved to the back of the queue: no attempt is used up, however long the files stay away.
        await this.repo.recordAlignment(bookId, row.provenance, { alignmentAttemptedAt });
        return source;
      }
      state = await this.saveAlignment(source);
    } catch (error) {
      // Recorded like any failed save, so one unreadable book cannot stay at the head of the batch.
      this.logFailure(bookId, started, error);
      state = 'failed';
    }
    const earlierFailures = row.alignmentIndexedAt?.getTime() === row.indexedAt.getTime() ? row.alignmentAttempts : 0;
    await this.repo.recordAlignment(bookId, row.provenance, {
      alignmentState: state,
      alignmentIndexedAt: row.indexedAt,
      alignmentAttemptedAt,
      alignmentAttempts: state === 'failed' ? earlierFailures + 1 : 0,
    });
    // Left ready: marking it stale would stop quick rebuilds and the phone app from using an index that still works.
    if (state === 'no_tracks')
      this.logger.warn(`[edition_sync.alignment] [fail] bookId=${bookId} reason=no_tracks - index names no source tracks, re-index to sync`);
    return state;
  }

  private async readSource(bookId: number, row: EditionSyncBookIndexRow): Promise<AlignmentSource | 'skipped' | 'unavailable'> {
    const { provenance } = row;
    if (!provenance || !(await checkEditionSyncSources(this.repo, bookId, row)).valid) return 'skipped';
    const audio = [...provenance.audio].sort((a, b) => a.order - b.order);
    const files = await this.repo.findBookFilesByIds([provenance.epub.bookFileId, ...audio.map((file) => file.bookFileId)]);
    const byId = new Map(files.map((file) => [file.id, file]));
    const epub = byId.get(provenance.epub.bookFileId);
    const tracks = audio.map((file) => byId.get(file.bookFileId)).filter((file): file is EditionSyncBookFileRef => file !== undefined);
    if (!epub || tracks.length !== audio.length) return 'skipped';
    const reachable = await stat(epub.absolutePath).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!reachable) return 'unavailable';
    const indexPath = await this.store.followMovedIndex(bookId, row);
    if (!indexPath || !(await this.store.matchesIndex(bookId, indexPath, provenance)))
      throw new Error('The timing index is missing, unreadable, or not the one recorded');
    return { bookId, alignedEpubPath: indexPath, indexPath, sources: { epub, audio: tracks } };
  }

  private logFailure(bookId: number, started: number, error: unknown): void {
    this.logger.warn(
      `[edition_sync.alignment] [fail] bookId=${bookId} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - alignment not saved`,
    );
  }

  private async saveAlignment({ bookId, alignedEpubPath, indexPath, sources }: AlignmentSource): Promise<EditionSyncAlignmentState> {
    const { epub, audio } = sources;
    if ((await this.repo.findAlignmentJobId(epub.id)) !== null) {
      const saved = await this.alignments.findForBook(bookId, [epub, ...audio], null);
      // A person's own alignment stands while it still fits the files: it may be by the word, or hold their decisions.
      if (saved.some((alignment) => alignment.epubFileId === epub.id && alignment.current)) return 'kept';
    }
    const report = await this.store.readReport(indexPath);
    const sourceTracks = report
      ? parseAlignmentReport(
          report,
          audio.map((file) => file.id),
        ).sourceTracks
      : null;
    if (!sourceTracks) return 'no_tracks';
    const summary = await this.alignments.save({
      jobId: null,
      epub: { id: epub.id, hash: required(epub.fileHash, 'EPUB content hash'), path: epub.absolutePath },
      audio: audio.map((file) => ({
        audioFileId: file.id,
        fileHash: required(file.fileHash, 'audio content hash'),
        durationSeconds: required(file.durationSeconds, 'audio duration'),
      })),
      alignedEpubPath,
      sourceTracks,
    });
    return summary ? 'saved' : 'unplaceable';
  }
}

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`The ${name} is not known yet`);
  return value;
}
