import { BadRequestException, ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { isAudioFormat, type AudiobookshelfSyncResult, type ReadStatus } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { hasReachedProgressThreshold } from '../../common/utils/progress-threshold.utils';
import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, AchievementEventsService } from '../achievement/achievement-events.service';
import { BookService } from '../book/book.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { LibraryService } from '../library/library.service';
import { AudiobookshelfReadingAttemptService } from '../user-book-status/audiobookshelf-reading-attempt.service';
import { UserBookStatusService } from '../user-book-status/user-book-status.service';
import { AudiobookshelfApiError, AudiobookshelfClientService, type AbsMediaProgress } from './audiobookshelf-client.service';
import { AudiobookshelfMatchService } from './audiobookshelf-match.service';
import { precedesUndoneRead } from './audiobookshelf-read-undo.participant';
import { AudiobookshelfRepository, type AbsBookAccessScope, type AbsFirstReadGate } from './audiobookshelf.repository';
import { AudiobookshelfProgressPushService, isWithinAbsDurationTolerance } from './audiobookshelf-progress-push.service';
import { AudiobookshelfSessionsService } from './audiobookshelf-sessions.service';
import { AudiobookshelfSyncCoordinatorService } from './audiobookshelf-sync-coordinator.service';
import { bookSelection, buildBookAccessScope, describeError, isAbsConnected, resolveUserTimeZone } from './audiobookshelf-user.utils';
import type { AudiobookshelfBookState, AudiobookshelfUserSetting } from './schema/audiobookshelf.schema';

export interface AudiobookshelfSyncOptions {
  // Re-apply every linked book even when ABS has not advanced past the last-synced watermark. Used
  // by full resync to re-baseline state after a toggle change.
  force?: boolean;
  // Run the deep reconciliation scan (full re-pagination) as the sessions phase instead of the
  // incremental watermark path.
  deepSessions?: boolean;
  // Reconcile the full ABS inventory (match new items) this run. Decoupled from the frequent progress
  // poll: only a fresh connection or an explicit rescan reconciles. Defaults to fresh-detection.
  reconcile?: boolean;
  // Hot tier: apply position/status for only the books currently in progress in ABS ("Continue
  // Listening"), skipping reconcile and the session ingest. Runs on a fast cadence for near-live
  // position; the full poll still handles finished books, sessions, and matching.
  hotInProgressOnly?: boolean;
  // Warm tier: hot-tier ticks set this at most every 90s to also ingest incremental sessions for
  // in-progress books (position still runs every 30s hot tick). Only ingests when a book is actually
  // in progress this run; never runs the deep scan.
  warmSessions?: boolean;
  // Cover every matched book this once, for an account that otherwise syncs only the chosen ones.
  allBooks?: boolean;
}

// Bounds the per-process duration-warning dedupe map (see `logDurationWarning`) across many users;
// cleared wholesale rather than evicted individually since a stale entry only costs one extra warn.
const DURATION_WARNING_SIGNATURE_CAP = 10_000;

// A position push holds the user's lock for about a second (one GET, one PATCH); a sync waits this
// long for it rather than failing with a conflict.
export const AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS = 10_000;

// Books one scheduled run catches up on, each with its own session requests; the rest follow in the next run.
const CATCH_UP_BOOKS_PER_RUN = 20;

// Upgrade-only ranking. A sync may promote a book toward completion but never move it backward.
// `abandoned` is terminal: in-progress ABS state never resurrects it, but `isFinished` still promotes to `read`.
const COMPLETION_RANK: Record<ReadStatus, number> = {
  unread: 0,
  want_to_read: 0,
  reading: 1,
  on_hold: 1,
  rereading: 1,
  skimmed: 2,
  read: 3,
  abandoned: 3,
};

export function resolveAbsTargetStatus(current: ReadStatus, isFinished: boolean): ReadStatus | null {
  if (current === 'abandoned') return isFinished ? 'read' : null;
  if (isFinished) return COMPLETION_RANK[current] >= 3 ? null : 'read';
  // ABS reports active playback. A finished book being listened to again is a reread: surface it as
  // active rather than leaving the status contradicting the in-progress attempt ABS already opened.
  // updateManual -> applyManualStatus adopts that attempt and projects reading vs rereading itself.
  if (current === 'read') return 'rereading';
  return COMPLETION_RANK[current] >= 1 ? null : 'reading';
}

export function resolveAbsPosition(
  files: { id: number; durationSeconds: number | null }[],
  currentTime: number,
): { currentFileId: number; positionSeconds: number } | null {
  if (files.length === 0) return null;
  const target = Math.max(0, currentTime);
  let cumulative = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const dur = file.durationSeconds ?? 0;
    const isLast = i === files.length - 1;
    if (target < cumulative + dur || isLast) {
      return { currentFileId: file.id, positionSeconds: Math.max(0, Math.min(target - cumulative, dur)) };
    }
    cumulative += dur;
  }
  const last = files[files.length - 1]!;
  return { currentFileId: last.id, positionSeconds: last.durationSeconds ?? 0 };
}

function msToDateKey(ms: number | null | undefined, timeZone: string): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  return toDateKeyInTimeZone(new Date(ms), timeZone);
}

/** `full`: a full resync. `reconcile`: matches the Audiobookshelf inventory first. `poll`: progress only. */
export type AudiobookshelfSyncKind = 'full' | 'reconcile' | 'poll';

export interface AudiobookshelfActiveSync {
  kind: AudiobookshelfSyncKind;
  startedAt: Date;
}

interface AppliedBooks {
  // Books whose BookOrbit position is waiting to be sent.
  pushPendingBookIds: Set<number>;
  failedItemIds: Set<string>;
}

interface AbsDueBook {
  mp: AbsMediaProgress;
  state: AudiobookshelfBookState;
  bookId: number;
  statusDue: boolean;
  positionDue: boolean;
}

/**
 * Everything the per-book apply step reads, fetched in one batched query per kind before the loop
 * instead of per book. Writes stay per-book (they are conditional), so the maps are kept
 * write-through: two ABS items can link to the same book, and a repeat pass must observe the write
 * the earlier one made, exactly as the per-book reads did.
 */
interface AbsSyncPreload {
  audioFilesByBookId: Map<number, { id: number; format: string | null; durationSeconds: number | null }[]>;
  audioProgressByBookId: Awaited<ReturnType<AudiobookshelfRepository['findAudioProgressForBooks']>>;
  firstReadGateByBookId: Map<number, AbsFirstReadGate>;
}

function newSyncResult(): AudiobookshelfSyncResult {
  return { matched: 0, statusApplied: 0, positionApplied: 0, sessionsApplied: 0, skipped: 0, failed: 0 };
}

/** The phases a book still owes for an Audiobookshelf update, or null when it owes none. */
function resolveDueBook(
  settings: AudiobookshelfUserSetting,
  mp: AbsMediaProgress,
  state: AudiobookshelfBookState,
  bookId: number,
  force: boolean,
): AbsDueBook | null {
  // Split per-phase watermarks: a skipped or disabled position phase must not consume the ABS
  // update a later position retry needs, and a status-only advance must not skip position.
  const statusDue = settings.syncStatus && (force || state.lastSyncedAbsUpdate == null || mp.lastUpdate > state.lastSyncedAbsUpdate);
  // Use only the position watermark: a null means position was never synced (e.g. matched before
  // its audio files were scanned, so the position phase skipped), and it must keep retrying until
  // it lands. Accepted cost: a legacy row that synced position under the pre-split single-watermark
  // scheme re-syncs position once (idempotent, harmless).
  const positionWatermark = state.lastSyncedPositionAbsUpdate;
  const positionDue = settings.syncPosition && (force || positionWatermark == null || mp.lastUpdate > positionWatermark);
  return statusDue || positionDue ? { mp, state, bookId, statusDue, positionDue } : null;
}

type PositionApplyReason = 'applied' | 'no_audio_files' | 'invalid_duration' | 'duration_mismatch' | 'local_newer' | 'no_position' | 'write_race';

interface PositionApplyResult {
  applied: boolean;
  watermarkAdvanced: boolean;
  pushPending: boolean;
  progressAt: Date | null;
  reason: PositionApplyReason;
}

@Injectable()
export class AudiobookshelfSyncService {
  private readonly logger = new Logger(AudiobookshelfSyncService.name);
  // Last warned position-skip signature per "userId:bookId", so the hot tier's 30s cadence doesn't
  // re-warn every tick for a book stuck out of tolerance. See `logDurationWarning`.
  private readonly durationWarningSignatures = new Map<string, string>();
  // Runs the Jobs area shows, by user. The 30s hot tier is left out: it ends before a page could show it.
  private readonly activeRuns = new Map<number, AudiobookshelfActiveSync>();

  constructor(
    private readonly repo: AudiobookshelfRepository,
    private readonly client: AudiobookshelfClientService,
    private readonly matchService: AudiobookshelfMatchService,
    private readonly attempts: AudiobookshelfReadingAttemptService,
    private readonly statusService: UserBookStatusService,
    private readonly sessionsService: AudiobookshelfSessionsService,
    private readonly libraryService: LibraryService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly progressPush: AudiobookshelfProgressPushService,
    private readonly coordinator: AudiobookshelfSyncCoordinatorService,
    private readonly bookService: BookService,
    @Optional() private readonly jobChanges?: JobChangesService,
  ) {}

  activeRun(userId: number): AudiobookshelfActiveSync | null {
    return this.activeRuns.get(userId) ?? null;
  }

  /**
   * Full resync: re-baseline the user's read state from scratch. Bypasses the per-book
   * `lastSyncedAbsUpdate` short-circuit (so single-toggle watermark advances re-apply) and runs the
   * deep reconciliation scan as the sessions phase (full re-pagination, not the incremental
   * watermark path). Same in-flight guard and disabled/unconfigured rejection as `sync`.
   */
  async fullResync(user: RequestUser): Promise<AudiobookshelfSyncResult> {
    return this.sync(user, { force: true, deepSessions: true, reconcile: true });
  }

  async sync(user: RequestUser, options: AudiobookshelfSyncOptions = {}): Promise<AudiobookshelfSyncResult> {
    const saved = await this.repo.findSettings(user.id);
    if (!saved || !isAbsConnected(saved)) {
      throw new BadRequestException('Audiobookshelf sync is not configured');
    }
    const settings: AudiobookshelfUserSetting = options.allBooks ? { ...saved, enabled: true } : saved;

    if (!(await this.coordinator.acquireSync(user.id, AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS))) {
      throw new ConflictException('An Audiobookshelf sync is already running');
    }

    // Fresh connection reconciles the whole inventory; subsequent syncs only poll progress against the
    // already-matched state. Forced paths (full resync, explicit rescan) always reconcile. The hot
    // tier never reconciles - it only refreshes position for already-matched in-progress books.
    const reconcile = options.hotInProgressOnly ? false : (options.reconcile ?? settings.initialReconcileCompletedAt == null);
    const startedAt = Date.now();
    // The 30s hot tier is silent unless it changed something or failed; the full poll keeps start/end.
    const quiet = options.hotInProgressOnly === true;
    const kind: AudiobookshelfSyncKind = options.force && options.deepSessions ? 'full' : reconcile ? 'reconcile' : 'poll';
    // Only full, reconcile and poll runs record how they ended for the Jobs area; the hot tier leaves it alone.
    const lastRun = (error: string | null) => (quiet ? {} : { lastRunFinishedAt: new Date(), lastRunKind: kind, lastRunError: error });
    if (!quiet) {
      this.activeRuns.set(user.id, { kind, startedAt: new Date(startedAt) });
      this.jobChanges?.notify({ type: 'audiobookshelf-sync', ownerId: user.id, state: true });
      this.logger.log(
        `[abs.sync] [start] userId=${user.id} syncStatus=${settings.syncStatus} syncPosition=${settings.syncPosition} force=${options.force === true} deepSessions=${options.deepSessions === true} reconcile=${reconcile} - sync started`,
      );
    }

    const result = newSyncResult();
    try {
      // Full inventory MATCH (no prune), run only on a fresh connection or an explicit rescan. When
      // skipped, the frequent poll applies progress against already-persisted book state instead of
      // re-materializing and re-matching the entire remote library.
      if (reconcile) {
        const matchSummary = await this.matchService.matchLibrary(user, settings.serverUrl, settings.apiToken, {
          force: options.force === true,
          excludedLibraryIds: settings.excludedLibraryIds ?? [],
          pathMappings: settings.pathMappings ?? [],
        });
        result.matched = matchSummary.autoLinked;
        // Stamp completion only after matchLibrary returns: a partial (page-by-page) reconcile that
        // throws leaves this null so the next sync retries the full reconcile instead of skipping it.
        await this.repo.updateSettings(user.id, { initialReconcileCompletedAt: new Date() });
      }

      // With no book chosen there is nothing to ask Audiobookshelf for, least of all years of sessions.
      const nothingChosen = !settings.enabled && (await this.repo.countSelectedBooks(user.id)) === 0;
      const mediaProgress = nothingChosen ? [] : (await this.client.getMe(user.id, settings.serverUrl, settings.apiToken)).mediaProgress;
      // Unlinked items need no pre-filter: findSyncableBookStatesByAbsItemIds already scopes to
      // linked, non-excluded, in-scope rows, so anything it omits is skipped in the loop below.
      // The hot tier narrows to books currently in progress ("Continue Listening") - not finished and
      // partway through - so a fast cadence stays cheap and never re-touches settled books.
      const progresses = mediaProgress.filter(
        (mp) => mp.libraryItemId && !mp.episodeId && (!options.hotInProgressOnly || (!mp.isFinished && mp.progress > 0 && mp.progress < 1)),
      );

      const progressItemIds = progresses.map((mp) => mp.libraryItemId!);
      const scope = { ...(await buildBookAccessScope(user, this.libraryService)), selection: bookSelection(settings) };
      const states = progressItemIds.length
        ? await this.repo.findSyncableBookStatesByAbsItemIds(user.id, scope, progressItemIds, settings.excludedLibraryIds ?? [])
        : [];
      const stateByItemId = new Map(states.map((state) => [state.absLibraryItemId, state]));

      const dueBooks: AbsDueBook[] = [];
      for (const mp of progresses) {
        const state = stateByItemId.get(mp.libraryItemId!);
        if (!state || state.bookId == null) {
          result.skipped++;
          continue;
        }
        const due = resolveDueBook(settings, mp, state, state.bookId, options.force === true);
        if (due) dueBooks.push(due);
        else result.skipped++;
      }

      const { pushPendingBookIds, failedItemIds } = await this.applyDueBooks(user, settings, dueBooks, result);

      if (!options.hotInProgressOnly) {
        if (!nothingChosen) await this.catchUpBooks(user, settings, scope, failedItemIds, result);
        await this.progressPush.sweepPending(user.id, bookSelection(settings));
      } else {
        // The hot tier does not sweep; hand the rows it marked to the debounced push so they go out
        // once this run releases the lock, not 15 minutes later.
        for (const bookId of pushPendingBookIds) this.progressPush.requestPush(user.id, bookId);
      }

      // Sessions ingest on the full/full-resync path (deep or incremental), and on the warm hot-tier
      // path but only when a book is actually in progress this run (the hot filter above already
      // narrowed `progresses` to in-progress books, so a non-empty array means there is warm work).
      // The warm path never runs the deep scan - deep stays tied to the full path's `deepSessions`.
      const warmSessionsDue = options.warmSessions === true && progresses.length > 0;
      let sessionsError: string | null = null;
      if (settings.syncSessions && !nothingChosen && (!options.hotInProgressOnly || warmSessionsDue)) {
        try {
          const sessions =
            options.deepSessions && !options.hotInProgressOnly
              ? await this.sessionsService.deepReconciliationScan(user, settings, { standalone: options.allBooks === true })
              : await this.sessionsService.syncSessions(user, settings, { quiet });
          result.sessionsApplied += sessions.inserted + sessions.updated;
        } catch (err) {
          // Isolate session-ingest failures: status/position work is already committed, so record the
          // error and still report those counts rather than failing the whole run.
          const { errorClass, error } = describeError(err);
          sessionsError = error;
          this.logger.error(
            `[abs.sync] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sessionsError}" - session ingest failed`,
          );
        }
      }

      await this.repo.updateSettings(user.id, {
        lastSyncedAt: new Date(),
        lastSyncError: sessionsError,
        // Only an answer from Audiobookshelf shows the token works, and a run with nothing chosen may not have asked.
        ...(settings.tokenRejectedAt && (reconcile || !nothingChosen) ? { tokenRejectedAt: null } : {}),
        ...lastRun(sessionsError),
      });
      const changed = result.statusApplied + result.positionApplied + result.sessionsApplied + result.failed > 0 || sessionsError != null;
      if (!quiet || changed) {
        this.logger.log(
          `[abs.sync] [end] userId=${user.id} durationMs=${Date.now() - startedAt} matched=${result.matched} statusApplied=${result.statusApplied} positionApplied=${result.positionApplied} sessionsApplied=${result.sessionsApplied} skipped=${result.skipped} failed=${result.failed} - sync completed`,
        );
      }
      return result;
    } catch (err) {
      const { errorClass, error } = describeError(err);
      // A rejected token never recovers on its own; without this the scheduler retries it forever. The
      // rest of the setup stays as the user left it.
      const tokenRejected = err instanceof AudiobookshelfApiError && (err.status === 401 || err.status === 403);
      this.logger.error(
        `[abs.sync] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" tokenRejected=${tokenRejected} - sync failed${tokenRejected ? ', automatic sync waits for a new token' : ''}`,
      );
      await this.repo
        .updateSettings(user.id, { ...(tokenRejected ? { tokenRejectedAt: new Date() } : {}), lastSyncError: error, ...lastRun(error) })
        .catch(() => undefined);
      throw err;
    } finally {
      this.coordinator.endSync(user.id);
      this.activeRuns.delete(user.id);
      if (!quiet) this.jobChanges?.notify({ type: 'audiobookshelf-sync', ownerId: user.id, state: true });
    }
  }

  /**
   * Syncs one matched book because the user asked for it, whether or not its switch is on: status,
   * position in both directions by the usual newest-wins rules, and all of its sessions. The account's
   * own last-sync time and watermarks are left alone. A part that fails is recorded as the book's sync
   * error and tried again by the next scheduled run if the book syncs by itself.
   */
  async syncBook(
    user: RequestUser,
    settings: AudiobookshelfUserSetting,
    state: AudiobookshelfBookState & { bookId: number },
  ): Promise<AudiobookshelfSyncResult> {
    if (!(await this.coordinator.acquireSync(user.id, AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS))) {
      throw new ConflictException('An Audiobookshelf sync is already running');
    }
    const startedAt = Date.now();
    const itemId = state.absLibraryItemId;
    const logIds = `userId=${user.id} bookId=${state.bookId} absItemId="${sanitizeLogValue(itemId)}"`;
    this.logger.log(`[abs.sync_book] [start] ${logIds} - book sync started`);
    const result = newSyncResult();
    try {
      const mp = await this.client.getMediaProgress(user.id, settings.serverUrl, settings.apiToken, itemId);
      // Audiobookshelf accepted the token, so automatic sync may go on.
      if (settings.tokenRejectedAt) await this.repo.updateSettings(user.id, { tokenRejectedAt: null, lastSyncError: null });
      const due = mp && resolveDueBook(settings, mp, state, state.bookId, false);
      if (due) await this.applyDueBooks(user, settings, [due], result);
      let problem: string | null = null;
      if (settings.pushPosition) {
        const { outcome } = await this.progressPush.pushBook(user.id, itemId);
        if (outcome === 'failed' || outcome === 'unreachable') problem = 'The position could not be sent to Audiobookshelf';
      }
      if (settings.syncSessions) {
        try {
          result.sessionsApplied = await this.ingestBookSessions(user, settings, state.bookId, itemId);
        } catch (err) {
          const { errorClass, error } = describeError(err);
          problem = error;
          this.logger.warn(
            `[abs.sync_book] [fail] ${logIds} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - book session ingest failed`,
          );
        }
      }
      // A failed status or position already left its own error on the row.
      if (result.failed > 0) await this.repo.updateBookState(user.id, itemId, { catchUpPending: true });
      else await this.repo.updateBookState(user.id, itemId, { lastSyncedAt: new Date(), syncError: problem, catchUpPending: problem !== null });
      this.logger.log(
        `[abs.sync_book] [end] ${logIds} durationMs=${Date.now() - startedAt} statusApplied=${result.statusApplied} positionApplied=${result.positionApplied} sessionsApplied=${result.sessionsApplied} failed=${result.failed} - book sync completed`,
      );
      return result;
    } catch (err) {
      const { errorClass, error } = describeError(err);
      this.logger.warn(
        `[abs.sync_book] [fail] ${logIds} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - book sync failed`,
      );
      // Only a 401 is about the token here; a 403 can mean this one item is off limits.
      if (err instanceof AudiobookshelfApiError && err.status === 401) {
        await this.repo.updateSettings(user.id, { tokenRejectedAt: new Date(), lastSyncError: error });
      }
      throw err;
    } finally {
      this.coordinator.endSync(user.id);
    }
  }

  /**
   * Finishes books whose first sync did not run or failed. This run has just applied their status and
   * position from Audiobookshelf; what no run goes back for is their older sessions and a position that
   * changed before they were turned on, which the push sweep after this sends.
   */
  private async catchUpBooks(
    user: RequestUser,
    settings: AudiobookshelfUserSetting,
    scope: AbsBookAccessScope,
    failedItemIds: Set<string>,
    result: AudiobookshelfSyncResult,
  ): Promise<void> {
    const books = await this.repo.findCatchUpBooks(user.id, scope, settings.excludedLibraryIds ?? [], CATCH_UP_BOOKS_PER_RUN);
    for (const { absLibraryItemId, bookId } of books) {
      if (bookId === null || failedItemIds.has(absLibraryItemId)) continue;
      const startedAt = Date.now();
      try {
        if (settings.syncSessions) result.sessionsApplied += await this.ingestBookSessions(user, settings, bookId, absLibraryItemId);
        if (settings.pushPosition) await this.repo.markPositionPushPending(user.id, absLibraryItemId);
        await this.repo.updateBookState(user.id, absLibraryItemId, { catchUpPending: false, syncError: null });
      } catch (err) {
        const { errorClass, error } = describeError(err);
        this.logger.warn(
          `[abs.catch_up] [fail] userId=${user.id} bookId=${bookId} absItemId="${sanitizeLogValue(absLibraryItemId)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - book catch-up failed`,
        );
        await this.repo.updateBookState(user.id, absLibraryItemId, { syncError: error });
        // The next book would meet the same dead server or refused token.
        if (err instanceof AudiobookshelfApiError && (err.code !== 'http' || err.status === 401)) return;
      }
    }
  }

  /** How many of one book's sessions were new or changed. */
  private async ingestBookSessions(
    user: RequestUser,
    settings: AudiobookshelfUserSetting,
    bookId: number,
    absLibraryItemId: string,
  ): Promise<number> {
    try {
      const { inserted, updated } = await this.sessionsService.syncBookSessions(user, settings, absLibraryItemId);
      return inserted + updated;
    } catch (err) {
      if (!(err instanceof AudiobookshelfApiError) || err.status !== 404) throw err;
      // An Audiobookshelf without the per-item route, or an item that is gone: asking again changes nothing.
      this.logger.debug(
        `[abs.sync_book] userId=${user.id} bookId=${bookId} absItemId="${sanitizeLogValue(absLibraryItemId)}" - Audiobookshelf has no session list for this book`,
      );
      return 0;
    }
  }

  /** Applies each due book on its own, so one failure never stops the rest. */
  private async applyDueBooks(
    user: RequestUser,
    settings: AudiobookshelfUserSetting,
    dueBooks: AbsDueBook[],
    result: AudiobookshelfSyncResult,
  ): Promise<AppliedBooks> {
    const startedAt = Date.now();
    const timeZone = resolveUserTimeZone(user);
    const preload = await this.preloadForDueBooks(user.id, dueBooks);
    const pushPendingBookIds = new Set<number>();
    const failedItemIds = new Set<string>();

    for (const { mp, state, bookId, statusDue, positionDue } of dueBooks) {
      try {
        const undoneAt = await this.repo.findReadUndoneAt(user.id, state.absLibraryItemId);
        const undone = precedesUndoneRead(mp, undoneAt);
        const outcome = await this.applyProgressToBook(
          user,
          bookId,
          mp,
          timeZone,
          { status: statusDue && !undone, position: positionDue && !(undone && mp.isFinished), undoneAt: undoneAt ?? undefined },
          state.lastSyncedProgressAt,
          settings.pushPosition,
          preload,
        );
        if (outcome.statusApplied) result.statusApplied++;
        if (outcome.positionApplied) result.positionApplied++;
        await this.repo.updateBookState(user.id, state.absLibraryItemId, {
          lastSyncedAt: new Date(),
          syncError: null,
          ...(statusDue ? { lastSyncedAbsUpdate: mp.lastUpdate } : {}),
          ...(outcome.positionWatermarkAdvanced
            ? { lastSyncedPositionAbsUpdate: mp.lastUpdate, lastSyncedProgressAt: outcome.positionProgressAt }
            : {}),
          ...(outcome.positionPushPending ? { pushPendingAt: new Date() } : {}),
        });
        if (outcome.positionPushPending) pushPendingBookIds.add(bookId);
      } catch (err) {
        result.failed++;
        failedItemIds.add(state.absLibraryItemId);
        const { errorClass, error } = describeError(err);
        this.logger.warn(
          `[abs.sync] [fail] userId=${user.id} bookId=${state.bookId} absItemId="${sanitizeLogValue(state.absLibraryItemId)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - book sync failed`,
        );
        await this.repo.updateBookState(user.id, state.absLibraryItemId, { syncError: error });
      }
    }
    return { pushPendingBookIds, failedItemIds };
  }

  /**
   * Applies one item's Audiobookshelf position to its matched book because the user chose it: the
   * watermark and newest-wins checks are skipped, every other position guard stays, and an applied
   * position advances the watermarks exactly like a scheduled pull. The caller holds the sync lock.
   */
  async pullPositionNow(
    user: RequestUser,
    state: Pick<AudiobookshelfBookState, 'absLibraryItemId'> & { bookId: number },
    mp: AbsMediaProgress,
  ): Promise<{ applied: boolean; reason: PositionApplyReason }> {
    const preload = await this.preloadPositions(user.id, [state.bookId]);
    const position = await this.applyPosition(user, state.bookId, mp, null, false, preload, { bypassNewestWins: true });
    await this.repo.updateBookState(user.id, state.absLibraryItemId, {
      lastSyncedAt: new Date(),
      syncError: null,
      ...(position.watermarkAdvanced ? { lastSyncedPositionAbsUpdate: mp.lastUpdate, lastSyncedProgressAt: position.progressAt } : {}),
    });
    return { applied: position.applied, reason: position.reason };
  }

  /**
   * One batched read per kind for the whole run for the position phase. Status reads stay per-book:
   * status transitions are rare, and a fresh read is what lets the upgrade-only rank guard see a
   * status the user set while the run was in flight. The position maps are safe to snapshot because
   * the write itself is guarded (CAS on revision) against concurrent local writes.
   */
  private async preloadForDueBooks(userId: number, dueBooks: AbsDueBook[]): Promise<AbsSyncPreload> {
    const firstReadBookIds = dueBooks.filter((book) => book.statusDue && !book.mp.isFinished).map((book) => book.bookId);
    const [positions, firstReadGateByBookId] = await Promise.all([
      this.preloadPositions(
        userId,
        dueBooks.filter((book) => book.positionDue).map((book) => book.bookId),
      ),
      this.repo.findFirstReadGatesForBooks(userId, firstReadBookIds),
    ]);
    return { ...positions, firstReadGateByBookId };
  }

  private async preloadPositions(userId: number, positionBookIds: number[]): Promise<AbsSyncPreload> {
    const [audioFilesByBookId, audioProgressByBookId] = await Promise.all([
      this.repo.findAudioFilesInPlayOrderForBooks(positionBookIds),
      this.repo.findAudioProgressForBooks(userId, positionBookIds),
    ]);
    return { audioFilesByBookId, audioProgressByBookId, firstReadGateByBookId: new Map() };
  }

  private async applyProgressToBook(
    user: RequestUser,
    bookId: number,
    mp: AbsMediaProgress,
    timeZone: string,
    due: { status: boolean; position: boolean; undoneAt?: number },
    positionSyncedProgressAt: Date | null,
    pushPosition: boolean,
    preload: AbsSyncPreload,
  ): Promise<{
    statusApplied: boolean;
    positionApplied: boolean;
    positionWatermarkAdvanced: boolean;
    positionPushPending: boolean;
    appliedStatus: ReadStatus | null;
    positionProgressAt: Date | null;
  }> {
    let statusApplied = false;
    let statusDeferred = false;
    let positionApplied = false;
    let positionWatermarkAdvanced = false;
    let positionPushPending = false;
    let appliedStatus: ReadStatus | null = null;
    let positionProgressAt: Date | null = null;
    const userId = user.id;

    const current = due.status ? ((await this.statusService.findOne(userId, bookId))?.status ?? 'unread') : null;
    if (current) {
      // Below the library reading threshold a first listen opens no read, but the status watermark advances.
      // A later listen moves mp.lastUpdate and makes the book due again. A lowered threshold takes
      // effect on the next listen or a forced sync.
      const gate = preload.firstReadGateByBookId.get(bookId);
      statusDeferred =
        !mp.isFinished &&
        (current === 'unread' || current === 'want_to_read') &&
        gate != null &&
        !gate.hasCompleted &&
        !hasReachedProgressThreshold(mp.progress * 100, gate.readingThreshold);
    }

    if (current && !statusDeferred) {
      const startedOn = msToDateKey(mp.startedAt, timeZone);
      const endedOn = mp.isFinished ? (msToDateKey(mp.finishedAt, timeZone) ?? msToDateKey(mp.lastUpdate, timeZone)) : null;

      // Attempts FIRST, then status. Reversing this creates a duplicate manual attempt dated today
      // and loses the ABS finish date.
      const imported = await this.attempts.importUnlinkedRead(userId, bookId, {
        origin: 'audiobookshelf',
        startedOn,
        endedOn,
        occurredOn: msToDateKey(mp.lastUpdate, timeZone) ?? undefined,
        timeZone,
        undoneAt: due.undoneAt,
      });

      // A finish only heard again leaves the book read; making it a reread would open the empty read
      // the import just declined.
      const target = imported === 'repeat' || imported === 'reopened' ? null : resolveAbsTargetStatus(current, mp.isFinished);
      if (target) {
        await this.statusService.updateManual(userId, bookId, { status: target });
        statusApplied = true;
        appliedStatus = target;
      } else {
        statusApplied = imported === 'reopened';
        appliedStatus = imported === 'reopened' ? ((await this.statusService.findOne(userId, bookId))?.status ?? current) : current;
        if (imported === 'reopened') await this.attempts.notifyAutoStatusChanged(userId, bookId, appliedStatus, current);
      }
    }

    if (due.position) {
      const position = await this.applyPosition(user, bookId, mp, positionSyncedProgressAt, pushPosition, preload);
      positionApplied = position.applied;
      positionWatermarkAdvanced = position.watermarkAdvanced;
      positionPushPending = position.pushPending;
      positionProgressAt = position.progressAt;
    }

    return { statusApplied, positionApplied, positionWatermarkAdvanced, positionPushPending, appliedStatus, positionProgressAt };
  }

  private async applyPosition(
    user: RequestUser,
    bookId: number,
    mp: AbsMediaProgress,
    syncedProgressAt: Date | null,
    pushPosition: boolean,
    preload: AbsSyncPreload,
    options: { bypassNewestWins?: boolean } = {},
  ): Promise<PositionApplyResult> {
    const userId = user.id;
    const skipped = (reason: PositionApplyReason): PositionApplyResult => ({
      applied: false,
      watermarkAdvanced: false,
      pushPending: false,
      progressAt: null,
      reason,
    });
    const files = (preload.audioFilesByBookId.get(bookId) ?? []).filter((file) => file.format && isAudioFormat(file.format));
    if (files.length === 0) return skipped('no_audio_files');

    if (!Number.isFinite(mp.duration) || mp.duration <= 0) {
      this.logDurationWarning(
        userId,
        bookId,
        'invalid',
        `[abs.sync] userId=${userId} bookId=${bookId} absDuration=${mp.duration} - position skipped: invalid ABS duration`,
      );
      return skipped('invalid_duration');
    }

    const totalDuration = files.reduce((sum, file) => sum + (file.durationSeconds ?? 0), 0);
    if (!isWithinAbsDurationTolerance(totalDuration, files.length, mp.duration)) {
      this.logDurationWarning(
        userId,
        bookId,
        `${totalDuration}:${mp.duration}`,
        `[abs.sync] userId=${userId} bookId=${bookId} localDuration=${totalDuration} absDuration=${mp.duration} - position skipped: duration mismatch`,
      );
      return skipped('duration_mismatch');
    }

    // A snapshot mismatch means local playback changed after the last ABS pull. Compare the activity
    // clocks so a still-newer ABS position can win. An equal clock is an ABS position we already
    // applied, so it must not be treated as newer local activity and echoed back.
    const local = preload.audioProgressByBookId.get(bookId);
    if (local && !options.bypassNewestWins) {
      const localChangedSincePull = syncedProgressAt != null && local.updatedAt.getTime() !== syncedProgressAt.getTime();
      if (localChangedSincePull && local.capturedAt.getTime() > mp.lastUpdate) {
        this.logger.debug(`[abs.sync] userId=${userId} bookId=${bookId} - position skipped: local progress is newer`);
        return { applied: false, watermarkAdvanced: true, pushPending: pushPosition, progressAt: syncedProgressAt, reason: 'local_newer' };
      }
      if (syncedProgressAt == null) {
        // No shared baseline yet. Newest activity wins like every later run; with push on, a winning
        // local row stays unsynced and pending until the push lands it on ABS. Without push, a local row
        // that is older but further along is kept too.
        if (pushPosition && local.capturedAt.getTime() > mp.lastUpdate) {
          this.logger.debug(`[abs.sync] userId=${userId} bookId=${bookId} - position skipped: local progress is newer, push pending`);
          return { applied: false, watermarkAdvanced: false, pushPending: true, progressAt: null, reason: 'local_newer' };
        }
        if (!pushPosition && (local.capturedAt.getTime() > mp.lastUpdate || (local.percentage ?? 0) > mp.progress * 100)) {
          this.logger.debug(`[abs.sync] userId=${userId} bookId=${bookId} - position skipped: local progress is newer`);
          return { applied: false, watermarkAdvanced: true, pushPending: false, progressAt: local.updatedAt, reason: 'local_newer' };
        }
      }
    }

    const resolved = resolveAbsPosition(files, mp.currentTime);
    if (!resolved) return skipped('no_position');

    const percentage = Math.max(0, Math.min(100, (mp.currentTime / mp.duration) * 100));
    const capturedAt = mp.lastUpdate ? new Date(mp.lastUpdate) : new Date();
    const written = await this.repo.upsertAudioProgressGuarded(
      userId,
      bookId,
      resolved.currentFileId,
      resolved.positionSeconds,
      percentage,
      local?.revision ?? null,
      capturedAt,
    );
    if (!written) {
      // The CAS missed: local playback wrote the row between the pre-load snapshot and this apply. The
      // ABS update was not applied, so the watermark must not record it; the next run re-snapshots and
      // re-decides, and the push (if on) compares the new local row against ABS.
      this.logger.debug(`[abs.sync] userId=${userId} bookId=${bookId} - position skipped: local progress won the write race`);
      return { applied: false, watermarkAdvanced: false, pushPending: pushPosition, progressAt: null, reason: 'write_race' };
    }
    this.durationWarningSignatures.delete(`${userId}:${bookId}`);
    preload.audioProgressByBookId.set(bookId, {
      currentFileId: written.currentFileId,
      positionSeconds: written.positionSeconds,
      percentage,
      capturedAt: written.capturedAt,
      updatedAt: written.updatedAt,
      revision: written.revision,
    });
    await this.bookService.syncEbookProgressForAudiobookPlayback(
      user,
      bookId,
      resolved.currentFileId,
      resolved.positionSeconds,
      percentage,
      capturedAt,
    );
    // Announce the position write on the shared bus like every other progress writer (web reader, Kobo,
    // KOReader), so source-agnostic listeners such as the reading-alignment sync observe ABS advances.
    this.achievementEvents.emit(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, {
      userId,
      bookId,
      bookFileId: resolved.currentFileId,
      progress: percentage,
      source: 'audiobookshelf',
      // ABS reports the real client playback time; carry it so a delayed poll of older progress cannot
      // look newer than a more recent local update and drag the same book's ebook backward.
      ...(mp.lastUpdate ? { occurredAt: new Date(mp.lastUpdate) } : {}),
    });
    return { applied: true, watermarkAdvanced: true, pushPending: false, progressAt: written.updatedAt, reason: 'applied' };
  }

  /**
   * The hot tier re-runs position apply every 30s for every in-progress book, so a book stuck out of
   * duration tolerance would otherwise log the same warning forever. Only the first occurrence of a
   * given signature (or a changed one) logs at warn; an identical repeat logs the same line at debug
   * so the condition stays visible in logs without flooding warn level. The map is cleared on an
   * applied position (see `applyPosition`) and capped so it cannot grow unbounded across many users.
   */
  private logDurationWarning(userId: number, bookId: number, signature: string, message: string): void {
    const key = `${userId}:${bookId}`;
    if (this.durationWarningSignatures.get(key) === signature) {
      this.logger.debug(message);
      return;
    }
    if (!this.durationWarningSignatures.has(key) && this.durationWarningSignatures.size >= DURATION_WARNING_SIGNATURE_CAP) {
      this.durationWarningSignatures.clear();
    }
    this.durationWarningSignatures.set(key, signature);
    this.logger.warn(message);
  }
}
