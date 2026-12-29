import { AudiobookshelfAudioPositionService } from './audiobookshelf-audio-position.service';
import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type {
  AudiobookshelfBookState,
  AudiobookshelfBookStatePage,
  AudiobookshelfBookSyncLink,
  AudiobookshelfBookSyncLive,
  AudiobookshelfDivergedReason,
  AudiobookshelfMatchMethod,
  AudiobookshelfReconcileDirection,
  AudiobookshelfSyncLinkStatus,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookService } from '../book/book.service';
import { LibraryService } from '../library/library.service';
import { AudiobookshelfApiError, AudiobookshelfClientService, type AbsItemCover, type AbsMediaProgress } from './audiobookshelf-client.service';
import { AudiobookshelfProgressPushService } from './audiobookshelf-progress-push.service';
import { AudiobookshelfSyncCoordinatorService } from './audiobookshelf-sync-coordinator.service';
import { AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS, AudiobookshelfSyncService } from './audiobookshelf-sync.service';
import { parseAndNormalizeServerUrl } from './audiobookshelf-url.utils';
import { AudiobookshelfRepository, type AbsAudioProgressSnapshot, type AbsBookAccessScope, type AbsBookStateView } from './audiobookshelf.repository';
import { bookSwitchPatch, buildBookAccessScope, describeError, isAbsConnected, isBookSyncOn } from './audiobookshelf-user.utils';
import type { ListAudiobookshelfBookStatesDto } from './dto';
import type { AudiobookshelfBookState as AudiobookshelfBookStateRow, AudiobookshelfUserSetting } from './schema/audiobookshelf.schema';

// A panel opening should not wait the full request timeout on a server that is down.
const AUDIOBOOKSHELF_LIVE_CHECK_TIMEOUT_MS = 4_000;
// Positions closer than this on the book clock are the same place: a player saves every few seconds
// and ABS rounds, so a smaller gap is noise rather than two different positions.
const AUDIOBOOKSHELF_DIVERGED_THRESHOLD_SECONDS = 60;

// An item's sync marks describe the book it was matched to, so another book starts from none.
const NEW_MATCH = {
  lastSyncedAt: null,
  lastSyncedAbsUpdate: null,
  lastSyncedPositionAbsUpdate: null,
  lastSyncedProgressAt: null,
  pushPendingAt: null,
  syncError: null,
  catchUpPending: true,
};

// How a book's switch reads before anything is set up.
const ALL_BOOKS = { enabled: true };

type SyncTargetState = AudiobookshelfBookStateRow & { bookId: number };

interface SyncTarget {
  settings: AudiobookshelfUserSetting;
  state: SyncTargetState;
}

interface LinkStatus {
  status: AudiobookshelfSyncLinkStatus;
  divergedReason: AudiobookshelfDivergedReason | null;
}

@Injectable()
export class AudiobookshelfBookStateService {
  private readonly logger = new Logger(AudiobookshelfBookStateService.name);

  constructor(
    private readonly repo: AudiobookshelfRepository,
    private readonly bookService: BookService,
    private readonly libraryService: LibraryService,
    private readonly client: AudiobookshelfClientService,
    private readonly syncService: AudiobookshelfSyncService,
    private readonly progressPush: AudiobookshelfProgressPushService,
    private readonly coordinator: AudiobookshelfSyncCoordinatorService,
    private readonly audioPosition: AudiobookshelfAudioPositionService,
  ) {}

  /** A small cover for an item in the user's own list, matched or not, fetched with the user's ABS token. */
  async getCoverThumbnail(user: RequestUser, absLibraryItemId: string, width: number): Promise<AbsItemCover> {
    const settings = await this.repo.findSettings(user.id);
    const row = settings && isAbsConnected(settings) ? await this.repo.findBookStateRow(user.id, absLibraryItemId) : undefined;
    if (!settings || !row || (row.bookId != null && !(await this.usableLinkState(user, settings, row)))) {
      throw new NotFoundException('Audiobookshelf item not found');
    }

    let cover: AbsItemCover | null;
    try {
      cover = await this.client.getItemCover(user.id, settings.serverUrl, settings.apiToken, absLibraryItemId, width);
    } catch (error) {
      if (error instanceof AudiobookshelfApiError) throw new BadGatewayException('Audiobookshelf cover unavailable');
      throw error;
    }
    if (!cover) throw new NotFoundException('Audiobookshelf item has no cover');
    return cover;
  }

  async findPositionSyncLink(user: RequestUser, bookId: number): Promise<AudiobookshelfBookSyncLink | null> {
    const settings = await this.repo.findSettings(user.id);
    if (!settings || !isAbsConnected(settings)) return null;

    await this.bookService.verifyBookAccess(bookId, user);
    const state = await this.usableLinkState(user, settings, await this.repo.findBookStateByBookId(user.id, bookId));
    return state ? this.toSyncLink(settings, state) : null;
  }

  private async usableLinkState(
    user: RequestUser,
    settings: AudiobookshelfUserSetting,
    state: AudiobookshelfBookStateRow | undefined,
  ): Promise<SyncTargetState | null> {
    if (
      !state ||
      state.bookId == null ||
      state.matchError != null ||
      state.manualUnlinked ||
      (state.absLibraryId && (settings.excludedLibraryIds ?? []).includes(state.absLibraryId)) ||
      !(await this.canAccessBook(user, state.bookId))
    ) {
      return null;
    }
    return state as SyncTargetState;
  }

  private pausedReasonFor(settings: AudiobookshelfUserSetting, state: AudiobookshelfBookStateRow): AudiobookshelfBookSyncLink['pausedReason'] {
    if (state.needsReview) return 'needs_review';
    if (!isBookSyncOn(settings, state)) return settings.enabled ? 'excluded' : 'not_selected';
    return settings.syncPosition || settings.pushPosition ? null : 'position_sync_off';
  }

  private toSyncLink(settings: AudiobookshelfUserSetting, state: SyncTargetState): AudiobookshelfBookSyncLink {
    const pausedReason = this.pausedReasonFor(settings, state);
    const normalizedServer = parseAndNormalizeServerUrl(settings.serverUrl);
    return {
      audioBookId: state.bookId,
      absLibraryItemId: state.absLibraryItemId,
      title: state.absTitle,
      authorName: state.absAuthorName,
      libraryName: state.absLibraryName,
      direction: settings.syncPosition && settings.pushPosition ? 'two_way' : settings.syncPosition ? 'from_abs' : 'to_abs',
      syncing: pausedReason === null,
      pausedReason,
      webUrl: normalizedServer ? `${normalizedServer}/item/${encodeURIComponent(state.absLibraryItemId)}` : null,
    };
  }

  /** Audiobookshelf's own progress for a matched item and whether anything is waiting to sync. */
  async getLiveSyncStatus(user: RequestUser, absLibraryItemId: string): Promise<AudiobookshelfBookSyncLive> {
    return this.liveStatusFor(user.id, await this.findItemSyncTarget(user, absLibraryItemId));
  }

  /**
   * The user's explicit answer to a diverged or waiting position: pull takes Audiobookshelf's position
   * and push sends BookOrbit's, each bypassing the automatic newest-wins rules but no safety guard.
   */
  async reconcile(user: RequestUser, absLibraryItemId: string, direction: AudiobookshelfReconcileDirection): Promise<AudiobookshelfBookSyncLive> {
    const target = await this.findItemSyncTarget(user, absLibraryItemId);
    const { bookId } = target.state;
    const logIds = `userId=${user.id} bookId=${bookId} absItemId="${sanitizeLogValue(absLibraryItemId)}" direction=${direction}`;
    const startedAt = Date.now();
    this.logger.log(`[abs.reconcile] [start] ${logIds} - reconcile started`);

    try {
      const { applied, reason } = direction === 'pull' ? await this.reconcilePull(user, target) : await this.reconcilePush(user.id, absLibraryItemId);
      this.logger.log(
        `[abs.reconcile] [end] ${logIds} durationMs=${Date.now() - startedAt} applied=${applied} reason=${reason} - reconcile completed`,
      );
    } catch (error) {
      const { errorClass, error: message } = describeError(error);
      this.logger.warn(
        `[abs.reconcile] [fail] ${logIds} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - reconcile failed`,
      );
      throw error;
    }

    return this.liveStatusFor(user.id, await this.findItemSyncTarget(user, absLibraryItemId));
  }

  /** Syncs one matched book now, whether or not it syncs on its own. */
  async syncNow(user: RequestUser, absLibraryItemId: string): Promise<AudiobookshelfBookState> {
    const { settings, state } = await this.findLinkedItem(user, absLibraryItemId);
    if (state.needsReview) throw new BadRequestException('Confirm this Audiobookshelf match before syncing it');
    await this.syncService.syncBook(user, settings, state);
    return this.viewOrThrow(user.id, absLibraryItemId, await buildBookAccessScope(user, this.libraryService));
  }

  private async reconcilePull(user: RequestUser, target: SyncTarget): Promise<{ applied: boolean; reason: string }> {
    if (!(await this.coordinator.acquireSync(user.id, AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS))) {
      throw new ConflictException('An Audiobookshelf sync is already running');
    }
    try {
      const { settings, state } = target;
      let remote: AbsMediaProgress | null;
      try {
        remote = await this.client.getMediaProgress(user.id, settings.serverUrl, settings.apiToken, state.absLibraryItemId);
      } catch (error) {
        if (error instanceof AudiobookshelfApiError) throw new BadGatewayException('Audiobookshelf progress unavailable');
        throw error;
      }
      if (!remote) return { applied: false, reason: 'no_remote_progress' };
      return await this.syncService.pullPositionNow(user, state, remote);
    } finally {
      this.coordinator.endSync(user.id);
    }
  }

  private async reconcilePush(userId: number, absLibraryItemId: string): Promise<{ applied: boolean; reason: string }> {
    if (!this.coordinator.tryStartPush(userId)) {
      throw new ConflictException('An Audiobookshelf sync or position push is already running');
    }
    try {
      const { outcome, reason } = await this.progressPush.pushPositionNow(userId, absLibraryItemId);
      if (outcome === 'unreachable' || outcome === 'failed') throw new BadGatewayException('Audiobookshelf position push failed');
      return { applied: outcome === 'pushed', reason };
    } finally {
      this.coordinator.endPush(userId);
    }
  }

  private async liveStatusFor(userId: number, { settings, state }: SyncTarget): Promise<AudiobookshelfBookSyncLive> {
    let reachable = true;
    const [remote, local] = await Promise.all([
      this.client
        .getMediaProgress(userId, settings.serverUrl, settings.apiToken, state.absLibraryItemId, AUDIOBOOKSHELF_LIVE_CHECK_TIMEOUT_MS)
        .catch((error: unknown) => {
          if (!(error instanceof AudiobookshelfApiError)) throw error;
          reachable = false;
          return null;
        }),
      this.repo.findAudioProgress(userId, state.bookId),
    ]);

    const link: LinkStatus = reachable ? await this.syncLinkStatus(settings, state, remote, local) : { status: 'unreachable', divergedReason: null };
    return {
      status: link.status,
      progress: remote
        ? { percentage: Math.max(0, Math.min(100, remote.progress * 100)), isFinished: remote.isFinished, lastUpdate: remote.lastUpdate }
        : null,
      local: local ? { percentage: Math.max(0, Math.min(100, local.percentage)), capturedAt: local.capturedAt.toISOString() } : null,
      divergedReason: link.divergedReason,
    };
  }

  private async syncLinkStatus(
    settings: AudiobookshelfUserSetting,
    state: SyncTargetState,
    remote: AbsMediaProgress | null,
    local: AbsAudioProgressSnapshot | undefined,
  ): Promise<LinkStatus> {
    const watermark = state.lastSyncedPositionAbsUpdate ?? 0;
    const absMovedSinceSync = remote !== null && remote.lastUpdate > watermark;
    // Every pull attempt stamps the row (lastSyncedAt, or updatedAt with syncError on a throw).
    const lastAttemptAt = state.syncError ? state.updatedAt : state.lastSyncedAt;

    if (settings.pushPosition && state.pushPendingAt) {
      // Mirrors the push decision: nothing new locally means nothing to send, and when both sides
      // moved the newer timestamp wins, so an ABS position newer than ours will be pulled instead.
      const localUnchanged = !local || (state.lastSyncedProgressAt !== null && local.updatedAt.getTime() === state.lastSyncedProgressAt.getTime());
      const absWins = absMovedSinceSync && local !== undefined && remote.lastUpdate > local.capturedAt.getTime();
      if (!localUnchanged && !absWins) return { status: 'sending', divergedReason: null };
    }

    // The pull leaves the watermark behind for positions it refuses for good (no audio files, a
    // duration mismatch, an unresolvable position), so a lagging watermark alone would read as
    // receiving forever; once an attempt has run since ABS changed, the lag is not closing.
    const pullPending = settings.syncPosition && absMovedSinceSync && !(lastAttemptAt && lastAttemptAt.getTime() >= remote.lastUpdate);
    if (pullPending) return { status: 'receiving', divergedReason: null };

    if (!remote || !local || !(await this.positionsDiverge(state.bookId, remote, local))) return { status: 'synced', divergedReason: null };

    const localNewer = local.capturedAt.getTime() > remote.lastUpdate;
    const pullRefused = remote.lastUpdate > local.capturedAt.getTime() && lastAttemptAt !== null && lastAttemptAt.getTime() >= remote.lastUpdate;
    const divergedReason: AudiobookshelfDivergedReason = localNewer && !settings.pushPosition ? 'push_off' : pullRefused ? 'pull_refused' : 'stale';
    return { status: 'diverged', divergedReason };
  }

  /** Compares both positions on the audiobook's own clock; no comparison is possible without a resolvable local position. */
  private async positionsDiverge(bookId: number, remote: AbsMediaProgress, local: AbsAudioProgressSnapshot): Promise<boolean> {
    if (!Number.isFinite(remote.currentTime)) return false;
    const position = await this.audioPosition.resolveAudioBookPosition(bookId, local.currentFileId, local.positionSeconds);
    if (!position) return false;
    return Math.abs(position.audioSeconds - remote.currentTime) > AUDIOBOOKSHELF_DIVERGED_THRESHOLD_SECONDS;
  }

  private async findItemSyncTarget(user: RequestUser, absLibraryItemId: string): Promise<SyncTarget> {
    const target = await this.findSyncTarget(user, () => this.repo.findBookStateRow(user.id, absLibraryItemId));
    if (!target) throw new NotFoundException('Audiobookshelf item not found');
    return target;
  }

  /** A matched item the user may see, whatever its switches say. */
  private async findLinkedItem(user: RequestUser, absLibraryItemId: string): Promise<SyncTarget> {
    const settings = await this.repo.findSettings(user.id);
    const state =
      settings && isAbsConnected(settings)
        ? await this.usableLinkState(user, settings, await this.repo.findBookStateRow(user.id, absLibraryItemId))
        : null;
    if (!settings || !state) throw new NotFoundException('Audiobookshelf item not found');
    return { settings, state };
  }

  /** The configured settings and a sync-eligible, accessible matched row, or null when the item is not position-synced. */
  private async findSyncTarget(
    user: RequestUser,
    locate: (settings: AudiobookshelfUserSetting) => Promise<AudiobookshelfBookStateRow | undefined>,
  ): Promise<SyncTarget | null> {
    const settings = await this.repo.findSettings(user.id);
    if (!settings || !isAbsConnected(settings) || !(settings.syncPosition || settings.pushPosition)) return null;
    const state = await locate(settings);
    if (!state || !this.isSyncEligible(settings, state)) return null;
    if (!(await this.canAccessBook(user, state.bookId))) return null;
    return { settings, state };
  }

  /** The same row eligibility the pull applies in findSyncableBookStatesByAbsItemIds. */
  private isSyncEligible(settings: AudiobookshelfUserSetting, state: AudiobookshelfBookStateRow): state is SyncTargetState {
    return (
      state.bookId != null &&
      !state.needsReview &&
      state.matchError == null &&
      isBookSyncOn(settings, state) &&
      !state.manualUnlinked &&
      !(state.absLibraryId && (settings.excludedLibraryIds ?? []).includes(state.absLibraryId))
    );
  }

  private async canAccessBook(user: RequestUser, bookId: number): Promise<boolean> {
    try {
      await this.bookService.verifyBookAccess(bookId, user);
      return true;
    } catch (error) {
      if (error instanceof NotFoundException) return false;
      throw error;
    }
  }

  async list(user: RequestUser, dto: ListAudiobookshelfBookStatesDto): Promise<AudiobookshelfBookStatePage> {
    const page = dto.page ?? 0;
    const pageSize = dto.pageSize ?? 20;
    const [scope, settings] = await Promise.all([buildBookAccessScope(user, this.libraryService), this.repo.findSettings(user.id)]);
    const { items, total } = await this.repo.listBookStates(user.id, scope, dto.bucket, page, pageSize, dto.q, settings?.excludedLibraryIds ?? []);
    return { items: items.map((item) => this.toApi(item, settings)), total, page, pageSize };
  }

  async confirm(user: RequestUser, absLibraryItemId: string): Promise<AudiobookshelfBookState> {
    const scope = await buildBookAccessScope(user, this.libraryService);
    const scoped = await this.repo.findBookStateView(user.id, absLibraryItemId, scope);
    if (!scoped) throw new NotFoundException('Audiobookshelf item not found');
    if (scoped.bookId == null || !scoped.needsReview) {
      throw new BadRequestException('This Audiobookshelf item is not awaiting review');
    }

    await this.repo.updateBookState(user.id, scoped.absLibraryItemId, {
      needsReview: false,
      matchError: null,
      manualUnlinked: false,
      catchUpPending: true,
    });
    this.logger.log(`[abs.confirm_match] [end] userId=${user.id} bookId=${scoped.bookId} - review match confirmed`);
    return this.viewOrThrow(user.id, scoped.absLibraryItemId, scope);
  }

  async link(user: RequestUser, absLibraryItemId: string, bookId: number): Promise<AudiobookshelfBookState> {
    await this.bookService.verifyBookAccess(bookId, user);
    const row = await this.repo.findBookStateRow(user.id, absLibraryItemId);
    if (!row) throw new NotFoundException('Audiobookshelf item not found');
    const scope = await buildBookAccessScope(user, this.libraryService);
    await this.assertCurrentStateInScope(user.id, absLibraryItemId, row.bookId, scope);

    await this.repo.updateBookState(user.id, absLibraryItemId, {
      ...(row.bookId === bookId ? {} : NEW_MATCH),
      // A finish taken back belongs to the book it was taken back on. After an unlink nothing says
      // whether this is that same book, so the mark stays rather than bring its finish back.
      ...(row.bookId !== null && row.bookId !== bookId ? { readUndoneAt: null } : {}),
      catchUpPending: true,
      bookId,
      matchMethod: 'manual',
      matchConfidence: null,
      needsReview: false,
      matchError: null,
      manualUnlinked: false,
      lastMatchAttemptAt: new Date(),
    });
    this.logger.log(`[abs.manual_link] [end] userId=${user.id} bookId=${bookId} - manual link set`);
    return this.viewOrThrow(user.id, absLibraryItemId, scope);
  }

  async unlink(user: RequestUser, absLibraryItemId: string): Promise<AudiobookshelfBookState> {
    const row = await this.repo.findBookStateRow(user.id, absLibraryItemId);
    if (!row) throw new NotFoundException('Audiobookshelf item not found');
    const scope = await buildBookAccessScope(user, this.libraryService);
    await this.assertCurrentStateInScope(user.id, absLibraryItemId, row.bookId, scope);

    await this.repo.updateBookState(user.id, absLibraryItemId, {
      ...NEW_MATCH,
      bookId: null,
      matchMethod: null,
      matchConfidence: null,
      needsReview: false,
      matchError: null,
      manualUnlinked: true,
      lastMatchAttemptAt: new Date(),
    });
    this.logger.log(`[abs.unlink] [end] userId=${user.id} previousBookId=${row.bookId ?? 'null'} - link cleared`);
    return this.viewOrThrow(user.id, absLibraryItemId, scope);
  }

  async setExclusion(user: RequestUser, absLibraryItemId: string, syncExcluded: boolean): Promise<AudiobookshelfBookState> {
    const row = await this.repo.findBookStateRow(user.id, absLibraryItemId);
    if (!row) throw new NotFoundException('Audiobookshelf item not found');
    const scope = await buildBookAccessScope(user, this.libraryService);
    await this.assertCurrentStateInScope(user.id, absLibraryItemId, row.bookId, scope);

    const settings = await this.repo.findSettings(user.id);
    await this.repo.updateBookState(user.id, absLibraryItemId, {
      ...bookSwitchPatch(settings ?? ALL_BOOKS, !syncExcluded),
      ...(syncExcluded ? {} : { catchUpPending: true }),
    });
    if (!syncExcluded) await this.catchUp(user, absLibraryItemId);
    return this.viewOrThrow(user.id, absLibraryItemId, scope);
  }

  /**
   * A book just switched on has progress and sessions older than the account's watermarks, which no
   * scheduled run goes back for. The row says it still owes them, so when this cannot run now, because
   * a sync is going or Audiobookshelf is down, the next full run does it.
   */
  private async catchUp(user: RequestUser, absLibraryItemId: string): Promise<void> {
    const startedAt = Date.now();
    try {
      const { settings, state } = await this.findLinkedItem(user, absLibraryItemId);
      if (!state.needsReview) await this.syncService.syncBook(user, settings, state);
    } catch (error) {
      const { errorClass, error: message } = describeError(error);
      this.logger.warn(
        `[abs.sync_book] [fail] userId=${user.id} absItemId="${sanitizeLogValue(absLibraryItemId)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - first sync after switching a book on did not run`,
      );
    }
  }

  private async assertCurrentStateInScope(
    userId: number,
    absLibraryItemId: string,
    bookId: number | null | undefined,
    scope: AbsBookAccessScope,
  ): Promise<void> {
    if (bookId == null) return;
    const view = await this.repo.findBookStateView(userId, absLibraryItemId, scope);
    if (!view) throw new NotFoundException('Audiobookshelf item not found');
  }

  private async viewOrThrow(userId: number, absLibraryItemId: string, scope: AbsBookAccessScope): Promise<AudiobookshelfBookState> {
    const [view, settings] = await Promise.all([this.repo.findBookStateView(userId, absLibraryItemId, scope), this.repo.findSettings(userId)]);
    if (!view) throw new NotFoundException('Audiobookshelf item not found');
    return this.toApi(view, settings);
  }

  private toApi(view: AbsBookStateView, settings: AudiobookshelfUserSetting | undefined): AudiobookshelfBookState {
    return {
      absLibraryItemId: view.absLibraryItemId,
      absTitle: view.absTitle ?? '',
      absAuthorName: view.absAuthorName,
      absSeriesName: view.absSeriesName,
      absLibraryName: view.absLibraryName,
      absPath: view.absPath,
      bookId: view.bookId,
      bookTitle: view.bookTitle,
      bookAuthorName: view.bookAuthorName,
      bookSeriesName: view.bookSeriesName,
      bookLibraryName: view.bookLibraryName,
      bookFolderPath: view.bookFolderPath,
      matchMethod: view.matchMethod as AudiobookshelfMatchMethod | null,
      matchConfidence: view.matchConfidence,
      needsReview: view.needsReview,
      matchError: view.matchError,
      syncExcluded: view.syncExcluded,
      syncOn: isBookSyncOn(settings ?? ALL_BOOKS, view),
      syncError: view.syncError,
      lastSyncedAt: view.lastSyncedAt?.toISOString() ?? null,
    };
  }
}
