import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AudiobookshelfReadingAttemptService } from '../user-book-status/audiobookshelf-reading-attempt.service';
import { UserBookStatusService } from '../user-book-status/user-book-status.service';
import { ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED } from '../achievement/achievement-events.service';
import { AudiobookshelfApiError, type AbsMediaProgress } from './audiobookshelf-client.service';
import { AudiobookshelfSyncCoordinatorService } from './audiobookshelf-sync-coordinator.service';
import {
  AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS,
  AudiobookshelfSyncService,
  resolveAbsPosition,
  resolveAbsTargetStatus,
} from './audiobookshelf-sync.service';

const mockRepo = {
  findSettings: vi.fn(),
  updateSettings: vi.fn(),
  findSyncableBookStatesByAbsItemIds: vi.fn(),
  updateBookState: vi.fn(),
  findReadUndoneAt: vi.fn(),
  findAudioFilesInPlayOrderForBooks: vi.fn(),
  findAudioProgressForBooks: vi.fn(),
  upsertAudioProgressGuarded: vi.fn(),
  findFirstReadGatesForBooks: vi.fn(),
  countSelectedBooks: vi.fn(),
  findCatchUpBooks: vi.fn(),
  markPositionPushPending: vi.fn(),
};

const mockClient = {
  getMe: vi.fn(),
  getMediaProgress: vi.fn(),
};

const mockMatchService = {
  matchLibrary: vi.fn(),
};

const mockAttempts = {
  importUnlinkedRead: vi.fn(),
  notifyAutoStatusChanged: vi.fn(),
};

const mockStatusService = {
  findOne: vi.fn(),
  updateManual: vi.fn(),
};

const mockSessionsService = {
  syncSessions: vi.fn(),
  deepReconciliationScan: vi.fn(),
  syncBookSessions: vi.fn(),
};

const mockLibraryService = {
  findAccessibleLibraryIds: vi.fn(),
};

const mockAchievementEvents = {
  emit: vi.fn(),
};

const mockProgressPush = {
  sweepPending: vi.fn(),
  requestPush: vi.fn(),
  pushBook: vi.fn(),
};

const mockBookService = {
  syncEbookProgressForAudiobookPlayback: vi.fn(),
};

function makeService(coordinator = new AudiobookshelfSyncCoordinatorService()) {
  return new AudiobookshelfSyncService(
    mockRepo as any,
    mockClient as any,
    mockMatchService as any,
    mockAttempts as any,
    mockStatusService as any,
    mockSessionsService as any,
    mockLibraryService as any,
    mockAchievementEvents as any,
    mockProgressPush as any,
    coordinator,
    mockBookService as any,
  );
}

const user = { id: 1, isSuperuser: true, active: true, permissions: [], contentFilters: undefined, settings: { timezone: 'UTC' } } as any;

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    serverUrl: 'http://abs.local',
    apiToken: 'token-abc',
    syncStatus: true,
    syncPosition: true,
    pushPosition: false,
    syncSessions: false,
    initialReconcileCompletedAt: new Date('2026-01-01T00:00:00Z'),
    excludedLibraryIds: [],
    ...overrides,
  };
}

function makeMp(overrides: Partial<AbsMediaProgress> = {}): AbsMediaProgress {
  return {
    id: 'mp-1',
    libraryItemId: 'item-1',
    episodeId: null,
    mediaItemId: 'media-1',
    duration: 1000,
    progress: 0.5,
    currentTime: 500,
    isFinished: false,
    lastUpdate: 5000,
    startedAt: 1000,
    finishedAt: null,
    ...overrides,
  };
}

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    absLibraryItemId: 'item-1',
    bookId: 10,
    lastSyncedAbsUpdate: null,
    lastSyncedPositionAbsUpdate: null,
    lastSyncedProgressAt: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** True if any updateSettings call carried the given key in its patch object. */
function updateSettingsPatchedKey(key: string): boolean {
  return mockRepo.updateSettings.mock.calls.some(([, patch]) => patch != null && Object.prototype.hasOwnProperty.call(patch, key));
}

describe('AudiobookshelfSyncService pure exports', () => {
  describe('resolveAbsTargetStatus', () => {
    it('surfaces a re-listen of a finished book as rereading', () => {
      expect(resolveAbsTargetStatus('read', false)).toBe('rereading');
    });

    it('promotes an in-progress book to reading', () => {
      expect(resolveAbsTargetStatus('unread', false)).toBe('reading');
    });

    it('promotes to read when ABS reports the book finished', () => {
      expect(resolveAbsTargetStatus('reading', true)).toBe('read');
    });

    it('treats abandoned as terminal for in-progress ABS state', () => {
      expect(resolveAbsTargetStatus('abandoned', false)).toBeNull();
    });

    it('still promotes abandoned to read when ABS reports finished', () => {
      expect(resolveAbsTargetStatus('abandoned', true)).toBe('read');
    });

    it('returns null when the current rank already equals the target (in-progress)', () => {
      expect(resolveAbsTargetStatus('reading', false)).toBeNull();
    });

    it('returns null when the current rank already equals the target (finished)', () => {
      expect(resolveAbsTargetStatus('read', true)).toBeNull();
    });
  });

  describe('resolveAbsPosition', () => {
    it('returns null for an empty file list', () => {
      expect(resolveAbsPosition([], 100)).toBeNull();
    });

    it('resolves an offset that falls within the first file', () => {
      const files = [
        { id: 1, durationSeconds: 100 },
        { id: 2, durationSeconds: 200 },
      ];
      expect(resolveAbsPosition(files, 50)).toEqual({ currentFileId: 1, positionSeconds: 50 });
    });

    it('resolves an offset that falls within the second file (within-file offset)', () => {
      const files = [
        { id: 1, durationSeconds: 100 },
        { id: 2, durationSeconds: 200 },
      ];
      expect(resolveAbsPosition(files, 150)).toEqual({ currentFileId: 2, positionSeconds: 50 });
    });

    it('clamps an offset past the end to the last file at its duration', () => {
      const files = [
        { id: 1, durationSeconds: 100 },
        { id: 2, durationSeconds: 200 },
      ];
      expect(resolveAbsPosition(files, 100000)).toEqual({ currentFileId: 2, positionSeconds: 200 });
    });
  });
});

describe('AudiobookshelfSyncService.sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRepo.findSettings.mockResolvedValue(makeSettings());
    mockRepo.updateSettings.mockResolvedValue({});
    mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([]);
    mockRepo.updateBookState.mockResolvedValue(undefined);
    mockStatusService.findOne.mockResolvedValue(null);
    mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map());
    mockRepo.findAudioProgressForBooks.mockResolvedValue(new Map());
    mockRepo.findFirstReadGatesForBooks.mockResolvedValue(new Map());
    mockRepo.upsertAudioProgressGuarded.mockResolvedValue({ capturedAt: new Date(5000), updatedAt: new Date('2026-07-20T00:00:00Z'), revision: 2 });
    mockClient.getMe.mockResolvedValue({ mediaProgress: [] });
    mockMatchService.matchLibrary.mockResolvedValue({ autoLinked: 0 });
    mockAttempts.importUnlinkedRead.mockResolvedValue(undefined);
    mockAttempts.notifyAutoStatusChanged.mockReset();
    mockStatusService.updateManual.mockResolvedValue(undefined);
    mockSessionsService.syncSessions.mockResolvedValue({ inserted: 0, updated: 0 });
    mockSessionsService.deepReconciliationScan.mockResolvedValue({ inserted: 0, updated: 0 });
    mockLibraryService.findAccessibleLibraryIds.mockResolvedValue([]);
    mockProgressPush.sweepPending.mockResolvedValue(undefined);
    mockRepo.findCatchUpBooks.mockResolvedValue([]);
  });

  describe('reconcile gate', () => {
    it('reconciles and stamps completion on a fresh connection', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ initialReconcileCompletedAt: null }));

      await makeService().sync(user);

      expect(mockMatchService.matchLibrary).toHaveBeenCalledTimes(1);
      expect(updateSettingsPatchedKey('initialReconcileCompletedAt')).toBe(true);
    });

    it('does not reconcile when the initial reconcile is already stamped', async () => {
      await makeService().sync(user);

      expect(mockMatchService.matchLibrary).not.toHaveBeenCalled();
    });

    it('always reconciles when options.reconcile is true even if already stamped', async () => {
      await makeService().sync(user, { reconcile: true });

      expect(mockMatchService.matchLibrary).toHaveBeenCalledTimes(1);
    });

    it('never reconciles in the hot in-progress-only tier, even on a fresh connection', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ initialReconcileCompletedAt: null }));

      await makeService().sync(user, { hotInProgressOnly: true });

      expect(mockMatchService.matchLibrary).not.toHaveBeenCalled();
    });

    it('leaves the initial-reconcile flag null when a partial reconcile throws (so the next sync retries)', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ initialReconcileCompletedAt: null }));
      mockMatchService.matchLibrary.mockRejectedValue(new Error('page 3 failed'));

      await expect(makeService().sync(user)).rejects.toThrow('page 3 failed');

      // The stamp happens only after matchLibrary returns, so a throw must leave it unwritten.
      expect(updateSettingsPatchedKey('initialReconcileCompletedAt')).toBe(false);
    });
  });

  describe('after its reader took a finish back', () => {
    const files = new Map([[10, [{ id: 1, format: 'mp3', durationSeconds: 1000 }]]]);

    it.each([
      ['leaves out an old finish and its position', { isFinished: true, finishedAt: 4000, progress: 1, currentTime: 1000 }, 0, 0],
      ['takes a later finish', { isFinished: true, finishedAt: 5000, progress: 1, currentTime: 1000 }, 1, 1],
      ['leaves out old progress but not its position', { lastUpdate: 4400 }, 0, 1],
    ])('%s', async (_name, mp, imports, positions) => {
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp(mp)] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState()]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(files);
      mockRepo.findReadUndoneAt.mockResolvedValueOnce(4500);

      const result = await makeService().sync(user, { force: true });

      expect(result.failed).toBe(0);
      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(imports);
      expect(mockStatusService.updateManual).toHaveBeenCalledTimes(imports);
      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(positions);
      if (imports) expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledWith(1, 10, expect.objectContaining({ undoneAt: 4500 }));
    });
  });

  describe('hot tier in-progress filter', () => {
    it('processes only in-progress mediaProgress and skips the sessions phase', async () => {
      const inProgress = makeMp({ id: 'mp-hot', libraryItemId: 'item-hot', isFinished: false, progress: 0.4, currentTime: 400 });
      const finished = makeMp({ id: 'mp-done', libraryItemId: 'item-done', isFinished: true, progress: 1, currentTime: 1000 });
      const unstarted = makeMp({ id: 'mp-new', libraryItemId: 'item-new', isFinished: false, progress: 0, currentTime: 0 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [inProgress, finished, unstarted] });
      // syncSessions would only ever be considered with syncSessions enabled; enable it to prove the
      // hot tier still bypasses it.
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ absLibraryItemId: 'item-hot', bookId: 77 })]);

      await makeService().sync(user, { hotInProgressOnly: true });

      expect(mockRepo.findSyncableBookStatesByAbsItemIds).toHaveBeenCalledWith(user.id, expect.anything(), ['item-hot'], []);
      expect(mockSessionsService.syncSessions).not.toHaveBeenCalled();
      expect(mockSessionsService.deepReconciliationScan).not.toHaveBeenCalled();
    });
  });

  describe('deselected-library exclusion', () => {
    it("passes the user's excludedLibraryIds through to the linked-row selection", async () => {
      const inProgress = makeMp({ id: 'mp-hot', libraryItemId: 'item-hot', isFinished: false, progress: 0.4, currentTime: 400 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [inProgress] });
      mockRepo.findSettings.mockResolvedValue(makeSettings({ excludedLibraryIds: ['lib-graphicaudio'] }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ absLibraryItemId: 'item-hot', bookId: 77 })]);

      await makeService().sync(user, { hotInProgressOnly: true });

      expect(mockRepo.findSyncableBookStatesByAbsItemIds).toHaveBeenCalledWith(user.id, expect.anything(), ['item-hot'], ['lib-graphicaudio']);
    });
  });

  describe('warm session tier (hot tick, incremental sessions for in-progress books)', () => {
    function wireInProgress() {
      const inProgress = makeMp({ id: 'mp-hot', libraryItemId: 'item-hot', isFinished: false, progress: 0.4, currentTime: 400 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [inProgress] });
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ absLibraryItemId: 'item-hot', bookId: 77 })]);
    }

    it('does NOT ingest sessions on a hot tick with warmSessions:false', async () => {
      wireInProgress();

      await makeService().sync(user, { hotInProgressOnly: true, warmSessions: false });

      expect(mockSessionsService.syncSessions).not.toHaveBeenCalled();
      expect(mockSessionsService.deepReconciliationScan).not.toHaveBeenCalled();
    });

    it('ingests INCREMENTAL sessions on a warm hot tick when a book is in progress', async () => {
      wireInProgress();

      await makeService().sync(user, { hotInProgressOnly: true, warmSessions: true });

      expect(mockSessionsService.syncSessions).toHaveBeenCalledTimes(1);
      // Warm path never runs the deep scan - that stays tied to the full/full-resync path.
      expect(mockSessionsService.deepReconciliationScan).not.toHaveBeenCalled();
    });

    it('does NOT ingest sessions on a warm hot tick when no book is in progress', async () => {
      // Only finished/unstarted books, so the hot filter narrows `progresses` to empty - no warm work.
      const finished = makeMp({ id: 'mp-done', libraryItemId: 'item-done', isFinished: true, progress: 1, currentTime: 1000 });
      const unstarted = makeMp({ id: 'mp-new', libraryItemId: 'item-new', isFinished: false, progress: 0, currentTime: 0 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [finished, unstarted] });
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true }));

      await makeService().sync(user, { hotInProgressOnly: true, warmSessions: true });

      expect(mockSessionsService.syncSessions).not.toHaveBeenCalled();
      expect(mockSessionsService.deepReconciliationScan).not.toHaveBeenCalled();
    });
  });

  describe('guards', () => {
    it('throws BadRequestException when settings are missing', async () => {
      mockRepo.findSettings.mockResolvedValue(null);
      await expect(makeService().sync(user)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws BadRequestException without a token', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ apiToken: '' }));
      await expect(makeService().sync(user)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a concurrent sync for the same user with ConflictException', async () => {
      const gate = deferred<{ mediaProgress: AbsMediaProgress[] }>();
      mockClient.getMe.mockReturnValue(gate.promise);
      const service = makeService();

      const first = service.sync(user);
      // Yield so the first sync passes the in-flight guard and parks on getMe.
      await Promise.resolve();

      await expect(service.sync(user)).rejects.toBeInstanceOf(ConflictException);

      gate.resolve({ mediaProgress: [] });
      await first;
    });

    it('marks the token as refused and keeps the setup when the client reports a 401', async () => {
      mockClient.getMe.mockRejectedValue(new AudiobookshelfApiError('unauthorized', 'http', 401));

      await expect(makeService().sync(user)).rejects.toBeInstanceOf(AudiobookshelfApiError);

      expect(mockRepo.updateSettings).toHaveBeenCalledWith(user.id, expect.objectContaining({ tokenRejectedAt: expect.any(Date) }));
      expect(updateSettingsPatchedKey('enabled')).toBe(false);
    });

    it('marks the token as refused on a 403', async () => {
      mockClient.getMe.mockRejectedValue(new AudiobookshelfApiError('forbidden', 'http', 403));

      await expect(makeService().sync(user)).rejects.toBeInstanceOf(AudiobookshelfApiError);

      expect(mockRepo.updateSettings).toHaveBeenCalledWith(user.id, expect.objectContaining({ tokenRejectedAt: expect.any(Date) }));
      expect(updateSettingsPatchedKey('enabled')).toBe(false);
    });
  });

  describe('while only chosen books sync', () => {
    beforeEach(() => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ enabled: false, syncSessions: true }));
      mockRepo.countSelectedBooks.mockResolvedValue(2);
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp()] });
    });

    it('looks only at the chosen books', async () => {
      await makeService().sync(user);

      expect(mockRepo.findSyncableBookStatesByAbsItemIds).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({ selection: 'included' }),
        ['item-1'],
        [],
      );
      expect(mockProgressPush.sweepPending).toHaveBeenCalledWith(user.id, 'included');
    });

    it('asks Audiobookshelf for nothing when no book is chosen, but still matches a new connection', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ enabled: false, syncSessions: true, initialReconcileCompletedAt: null }));
      mockRepo.countSelectedBooks.mockResolvedValue(0);

      await makeService().sync(user);

      expect(mockMatchService.matchLibrary).toHaveBeenCalledTimes(1);
      expect(mockClient.getMe).not.toHaveBeenCalled();
      expect(mockSessionsService.syncSessions).not.toHaveBeenCalled();
    });

    it('covers every matched book once when asked to, without saving that choice', async () => {
      await makeService().sync(user, { allBooks: true, deepSessions: true });

      expect(mockSessionsService.deepReconciliationScan).toHaveBeenCalledWith(user, expect.anything(), { standalone: true });

      expect(mockRepo.findSyncableBookStatesByAbsItemIds).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({ selection: 'not_excluded' }),
        ['item-1'],
        [],
      );
      expect(mockProgressPush.sweepPending).toHaveBeenCalledWith(user.id, 'not_excluded');
      expect(updateSettingsPatchedKey('enabled')).toBe(false);
    });
  });

  it('forgets a refused token after a sync that works', async () => {
    mockRepo.findSettings.mockResolvedValue(makeSettings({ tokenRejectedAt: new Date() }));

    await makeService().sync(user);

    expect(mockRepo.updateSettings).toHaveBeenCalledWith(user.id, expect.objectContaining({ tokenRejectedAt: null }));
  });

  it('keeps a token marked as refused when nothing chosen means Audiobookshelf was not asked', async () => {
    mockRepo.findSettings.mockResolvedValue(makeSettings({ enabled: false, tokenRejectedAt: new Date() }));
    mockRepo.countSelectedBooks.mockResolvedValue(0);

    await makeService().sync(user);

    expect(updateSettingsPatchedKey('tokenRejectedAt')).toBe(false);
  });

  describe('books that still owe a catch-up', () => {
    beforeEach(() => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true, pushPosition: true }));
      mockRepo.findCatchUpBooks.mockResolvedValue([makeState(), makeState({ absLibraryItemId: 'item-2', bookId: 11 })]);
      mockSessionsService.syncBookSessions.mockResolvedValue({ inserted: 3, updated: 0 });
    });

    it('brings in their older sessions and queues their position before the push sweep', async () => {
      const result = await makeService().sync(user);

      expect(mockSessionsService.syncBookSessions.mock.calls.map((call) => call[2])).toEqual(['item-1', 'item-2']);
      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-2', { catchUpPending: false, syncError: null });
      expect(mockRepo.markPositionPushPending.mock.invocationCallOrder[1]).toBeLessThan(mockProgressPush.sweepPending.mock.invocationCallOrder[0]);
      expect(result.sessionsApplied).toBe(6);
    });

    it('leaves them for the full run on the hot tier', async () => {
      await makeService().sync(user, { hotInProgressOnly: true });

      expect(mockRepo.findCatchUpBooks).not.toHaveBeenCalled();
    });

    it('goes on after one book fails, and keeps that one for the next run', async () => {
      mockSessionsService.syncBookSessions.mockRejectedValueOnce(new AudiobookshelfApiError('server error', 'http', 500));

      await makeService().sync(user);

      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-1', { syncError: 'server error' });
      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-2', { catchUpPending: false, syncError: null });
    });

    it('stops when Audiobookshelf is down', async () => {
      mockSessionsService.syncBookSessions.mockRejectedValue(new AudiobookshelfApiError('timed out', 'timeout'));

      await makeService().sync(user);

      expect(mockSessionsService.syncBookSessions).toHaveBeenCalledTimes(1);
    });
  });

  describe('syncBook', () => {
    const settings = makeSettings({ enabled: false, syncSessions: true, pushPosition: true }) as any;
    const state = makeState() as any;

    beforeEach(() => {
      mockClient.getMediaProgress.mockResolvedValue(makeMp());
      mockRepo.findReadUndoneAt.mockResolvedValue(null);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 1, format: 'mp3', durationSeconds: 1000 }]]]));
      mockSessionsService.syncBookSessions.mockResolvedValue({ inserted: 4, updated: 0 });
      mockProgressPush.pushBook.mockResolvedValue({ outcome: 'pushed', reason: 'pushed' });
    });

    it('brings in status, position and sessions for that book and leaves the account alone', async () => {
      const result = await makeService().syncBook(user, settings, state);

      expect(result).toMatchObject({ positionApplied: 1, sessionsApplied: 4, failed: 0 });
      expect(mockSessionsService.syncBookSessions).toHaveBeenCalledWith(user, settings, 'item-1');
      expect(mockProgressPush.pushBook).toHaveBeenCalledWith(user.id, 'item-1');
      expect(mockClient.getMe).not.toHaveBeenCalled();
      expect(mockRepo.updateSettings).not.toHaveBeenCalled();
    });

    it('leaves a position it already has alone, so an old one cannot come back', async () => {
      const known = makeState({ lastSyncedAbsUpdate: 5000, lastSyncedPositionAbsUpdate: 5000 }) as any;

      await expect(makeService().syncBook(user, settings, known)).resolves.toMatchObject({ statusApplied: 0, positionApplied: 0 });
      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    });

    it('counts a book never opened in Audiobookshelf as synced', async () => {
      mockClient.getMediaProgress.mockResolvedValue(null);

      await makeService().syncBook(user, settings, state);

      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-1', {
        lastSyncedAt: expect.any(Date),
        syncError: null,
        catchUpPending: false,
      });
    });

    it('counts a book with no session list of its own as done', async () => {
      mockSessionsService.syncBookSessions.mockRejectedValue(new AudiobookshelfApiError('missing', 'http', 404));

      await expect(makeService().syncBook(user, settings, state)).resolves.toMatchObject({ positionApplied: 1, sessionsApplied: 0 });
      expect(mockRepo.updateBookState).toHaveBeenLastCalledWith(
        user.id,
        'item-1',
        expect.objectContaining({ syncError: null, catchUpPending: false }),
      );
    });

    it('keeps status and position when the sessions fail, and says so on the book', async () => {
      mockSessionsService.syncBookSessions.mockRejectedValue(new AudiobookshelfApiError('timed out', 'timeout'));

      await expect(makeService().syncBook(user, settings, state)).resolves.toMatchObject({ positionApplied: 1, sessionsApplied: 0 });
      expect(mockRepo.updateBookState).toHaveBeenLastCalledWith(
        user.id,
        'item-1',
        expect.objectContaining({ syncError: 'timed out', catchUpPending: true }),
      );
    });

    it.each(['failed', 'unreachable'])('says so on the book when its position was not sent (%s)', async (outcome) => {
      mockProgressPush.pushBook.mockResolvedValue({ outcome, reason: 'error' });

      await makeService().syncBook(user, settings, state);

      expect(mockRepo.updateBookState).toHaveBeenLastCalledWith(
        user.id,
        'item-1',
        expect.objectContaining({ syncError: expect.stringContaining('could not be sent'), catchUpPending: true }),
      );
    });

    it('keeps the error of a status or position that could not be applied', async () => {
      mockRepo.upsertAudioProgressGuarded.mockRejectedValue(new Error('write failed'));

      await expect(makeService().syncBook(user, settings, state)).resolves.toMatchObject({ failed: 1 });
      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-1', { syncError: 'write failed' });
      expect(mockRepo.updateBookState).toHaveBeenLastCalledWith(user.id, 'item-1', { catchUpPending: true });
    });

    it('lets automatic sync go on again once Audiobookshelf accepts the token', async () => {
      await makeService().syncBook(user, { ...settings, tokenRejectedAt: new Date() }, state);

      expect(mockRepo.updateSettings).toHaveBeenCalledWith(user.id, { tokenRejectedAt: null, lastSyncError: null });
    });

    it('marks the token as refused on a 401 and frees the lock', async () => {
      const coordinator = new AudiobookshelfSyncCoordinatorService();
      mockClient.getMediaProgress.mockRejectedValue(new AudiobookshelfApiError('unauthorized', 'http', 401));

      await expect(makeService(coordinator).syncBook(user, settings, state)).rejects.toBeInstanceOf(AudiobookshelfApiError);

      expect(mockRepo.updateSettings).toHaveBeenCalledWith(user.id, expect.objectContaining({ tokenRejectedAt: expect.any(Date) }));
      expect(coordinator.isSyncRunning(user.id)).toBe(false);
    });
  });

  describe('Jobs area run tracking', () => {
    function watchedService(notify: ReturnType<typeof vi.fn>) {
      return new AudiobookshelfSyncService(
        mockRepo as any,
        mockClient as any,
        mockMatchService as any,
        mockAttempts as any,
        mockStatusService as any,
        mockSessionsService as any,
        mockLibraryService as any,
        mockAchievementEvents as any,
        mockProgressPush as any,
        new AudiobookshelfSyncCoordinatorService(),
        mockBookService as any,
        { notify } as any,
      );
    }

    it('records the running sync with its kind and announces its start and end', async () => {
      const notify = vi.fn();
      const service = watchedService(notify);
      const gate = deferred<{ mediaProgress: AbsMediaProgress[] }>();
      mockClient.getMe.mockReturnValue(gate.promise);

      const run = service.fullResync(user);
      await vi.waitFor(() => expect(service.activeRun(user.id)).toMatchObject({ kind: 'full' }));
      expect(notify).toHaveBeenCalledTimes(1);
      gate.resolve({ mediaProgress: [] });
      await run;

      expect(service.activeRun(user.id)).toBeNull();
      expect(notify).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenLastCalledWith({ type: 'audiobookshelf-sync', ownerId: user.id, state: true });
    });

    it('keeps the hot tier out of the list, quiet, and off the last-run record whether it succeeds or fails', async () => {
      const notify = vi.fn();
      const service = watchedService(notify);

      await service.sync(user, { hotInProgressOnly: true });
      expect(service.activeRun(user.id)).toBeNull();

      mockClient.getMe.mockRejectedValue(new Error('offline'));
      await expect(service.sync(user, { hotInProgressOnly: true })).rejects.toThrow('offline');

      expect(notify).not.toHaveBeenCalled();
      expect(updateSettingsPatchedKey('lastSyncError')).toBe(true);
      for (const key of ['lastRunFinishedAt', 'lastRunKind', 'lastRunError']) expect(updateSettingsPatchedKey(key)).toBe(false);
    });

    it('records how a full, reconcile or poll run ended, failure included', async () => {
      const service = watchedService(vi.fn());
      await service.sync(user);
      expect(mockRepo.updateSettings).toHaveBeenLastCalledWith(
        user.id,
        expect.objectContaining({ lastRunFinishedAt: expect.any(Date), lastRunKind: 'poll', lastRunError: null }),
      );

      mockClient.getMe.mockRejectedValue(new Error('offline'));
      await expect(service.fullResync(user)).rejects.toThrow('offline');
      expect(mockRepo.updateSettings).toHaveBeenLastCalledWith(
        user.id,
        expect.objectContaining({ lastSyncError: 'offline', lastRunFinishedAt: expect.any(Date), lastRunKind: 'full', lastRunError: 'offline' }),
      );
    });

    it('names a plain poll and a reconcile apart', async () => {
      const notify = vi.fn();
      const service = watchedService(notify);
      const gate = deferred<{ mediaProgress: AbsMediaProgress[] }>();
      mockClient.getMe.mockReturnValue(gate.promise);

      const run = service.sync(user);
      await vi.waitFor(() => expect(service.activeRun(user.id)).toMatchObject({ kind: 'poll' }));
      gate.resolve({ mediaProgress: [] });
      await run;

      mockClient.getMe.mockResolvedValue({ mediaProgress: [] });
      const gated = deferred<{ autoLinked: number }>();
      mockMatchService.matchLibrary.mockReturnValue(gated.promise);
      const reconcile = service.sync(user, { reconcile: true });
      await vi.waitFor(() => expect(service.activeRun(user.id)).toMatchObject({ kind: 'reconcile' }));
      gated.resolve({ autoLinked: 0 });
      await reconcile;
    });
  });

  describe('first read below the library reading threshold', () => {
    function wire(progress: number, gate: { readingThreshold: number; hasCompleted: boolean }, status: string | null = null, lastUpdate = 5000) {
      const mp = makeMp({ progress, currentTime: progress * 1000, duration: 1000, lastUpdate });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [mp] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findFirstReadGatesForBooks.mockResolvedValue(new Map([[10, gate]]));
      mockStatusService.findOne.mockResolvedValue(status ? { status } : null);
      return mp;
    }

    function bookStatePatch(): Record<string, unknown> {
      return mockRepo.updateBookState.mock.calls.at(-1)![2];
    }

    it('opens no read, advances the status watermark, still applies the position', async () => {
      wire(0.03, { readingThreshold: 5, hasCompleted: false });

      const result = await makeService().sync(user);

      expect(mockRepo.findFirstReadGatesForBooks).toHaveBeenCalledWith(user.id, [10]);
      expect(mockAttempts.importUnlinkedRead).not.toHaveBeenCalled();
      expect(mockStatusService.updateManual).not.toHaveBeenCalled();
      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(1);
      expect(result.positionApplied).toBe(1);
      expect(bookStatePatch()).toHaveProperty('lastSyncedAbsUpdate', 5000);
      expect(bookStatePatch()).toHaveProperty('lastSyncedPositionAbsUpdate', 5000);
    });

    it('opens the read once a later run crosses the threshold', async () => {
      wire(0.03, { readingThreshold: 5, hasCompleted: false });
      const service = makeService();
      await service.sync(user);

      wire(0.06, { readingThreshold: 5, hasCompleted: false }, null, 6000);
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([
        makeState({ bookId: 10, lastSyncedAbsUpdate: 5000, lastSyncedPositionAbsUpdate: 5000 }),
      ]);
      await service.sync(user);

      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(1);
      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, 10, { status: 'reading' });
      expect(bookStatePatch()).toHaveProperty('lastSyncedAbsUpdate', 6000);
    });

    it('does not re-evaluate a held book while Audiobookshelf has not moved', async () => {
      wire(0.03, { readingThreshold: 5, hasCompleted: false });
      const service = makeService();
      await service.sync(user);

      const { lastUpdate } = wire(0.03, { readingThreshold: 1, hasCompleted: false });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([
        makeState({ bookId: 10, lastSyncedAbsUpdate: lastUpdate, lastSyncedPositionAbsUpdate: lastUpdate }),
      ]);
      mockStatusService.findOne.mockClear();
      mockRepo.updateBookState.mockClear();
      await service.sync(user);

      expect(mockAttempts.importUnlinkedRead).not.toHaveBeenCalled();
      expect(mockStatusService.findOne).not.toHaveBeenCalled();
      expect(mockRepo.updateBookState).not.toHaveBeenCalled();
    });

    it('does not gate a book that already has a completed read', async () => {
      wire(0.01, { readingThreshold: 5, hasCompleted: true });
      await makeService().sync(user);
      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(1);
    });

    it('does not gate a book already marked as reading', async () => {
      wire(0.01, { readingThreshold: 5, hasCompleted: false }, 'reading');
      await makeService().sync(user);
      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(1);
    });

    it('gates a want-to-read book below the threshold', async () => {
      wire(0.01, { readingThreshold: 5, hasCompleted: false }, 'want_to_read');
      await makeService().sync(user);
      expect(mockAttempts.importUnlinkedRead).not.toHaveBeenCalled();
      expect(mockStatusService.updateManual).not.toHaveBeenCalled();
    });

    it('never gates a finish and does not load gates for finished items', async () => {
      const finished = makeMp({ isFinished: true, progress: 1, currentTime: 1000, duration: 1000, finishedAt: 1_700_000_000_000 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [finished] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);

      await makeService().sync(user);

      expect(mockRepo.findFirstReadGatesForBooks).toHaveBeenCalledWith(user.id, []);
      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(1);
      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, 10, { status: 'read' });
    });
  });

  describe('status is not double-written', () => {
    it('routes a finish through importUnlinkedRead + a single updateManual, and position through upsertAudioProgressGuarded', async () => {
      const finished = makeMp({ isFinished: true, progress: 1, currentTime: 1000, duration: 1000, finishedAt: 1_700_000_000_000 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [finished] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockStatusService.findOne.mockResolvedValue({ status: 'reading' });
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));

      await makeService().sync(user);

      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledTimes(1);
      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledWith(user.id, 10, expect.objectContaining({ origin: 'audiobookshelf' }));
      expect(mockStatusService.updateManual).toHaveBeenCalledTimes(1);
      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, 10, { status: 'read' });
      // Position write goes through the bare ABS upsert (no status side-effect), never a second status derivation.
      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 1000, 100, null, new Date(5000));
    });

    it('surfaces an in-progress re-listen of a finished book as rereading', async () => {
      const relisten = makeMp({ isFinished: false, progress: 0.4, currentTime: 400, duration: 1000 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [relisten] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockStatusService.findOne.mockResolvedValue({ status: 'read' });
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));

      await makeService().sync(user);

      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, 10, { status: 'rereading' });
    });

    it('leaves a finished book read when its in-progress state only repeats the latest finish', async () => {
      const bounced = makeMp({ isFinished: false, progress: 0.4, currentTime: 400, duration: 1000 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [bounced] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockStatusService.findOne.mockResolvedValue({ status: 'read' });
      mockAttempts.importUnlinkedRead.mockResolvedValue('repeat');
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));

      await makeService().sync(user);

      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledWith(
        user.id,
        10,
        expect.objectContaining({ endedOn: null, occurredOn: expect.any(String) }),
      );
      expect(mockStatusService.updateManual).not.toHaveBeenCalled();
    });
    it.each(['reading', 'rereading'] as const)('notifies status and Kobo when ABS reopens as %s', async (status) => {
      const kobo = { isEnabled: vi.fn().mockResolvedValue(true), project: vi.fn().mockResolvedValue([10]) };
      const statusService = new UserBookStatusService({} as never, mockAchievementEvents as never, kobo as never);
      const attempts = new AudiobookshelfReadingAttemptService({} as never, {} as never, {} as never, mockAchievementEvents as never, statusService, {
        notify: vi.fn(),
      } as never);
      mockAttempts.notifyAutoStatusChanged.mockImplementation(attempts.notifyAutoStatusChanged.bind(attempts));
      const bounced = makeMp({ isFinished: false, progress: 0.4, currentTime: 400, duration: 1000 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [bounced] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockStatusService.findOne.mockResolvedValueOnce({ status: 'read' }).mockResolvedValue({ status });
      mockAttempts.importUnlinkedRead.mockResolvedValue('reopened');
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));

      const result = await makeService().sync(user);
      expect(result.statusApplied).toBe(1);
      expect(mockAchievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
        userId: user.id,
        bookId: 10,
        newStatus: status,
        previousStatus: 'read',
      });
      expect(kobo.project).toHaveBeenCalledExactlyOnceWith(user.id, [10], status);

      expect(mockAttempts.importUnlinkedRead).toHaveBeenCalledWith(
        user.id,
        10,
        expect.objectContaining({ endedOn: null, occurredOn: expect.any(String) }),
      );
      expect(mockStatusService.updateManual).not.toHaveBeenCalled();
    });
  });

  describe('applyPosition guards (position-only sync)', () => {
    function positionSettings() {
      return makeSettings({ syncStatus: false, syncPosition: true });
    }

    it('skips position when the book has no audio files', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp()] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map());

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    });

    it('does not re-apply a pushed position whose ABS timestamp equals the outbound watermark', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ lastUpdate: 5000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedPositionAbsUpdate: 5000 })]);

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    });

    it('skips position when the ABS duration is invalid (<= 0)', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 0 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    });

    it('skips position when local progress is newer (newest-wins)', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ progress: 0.5, currentTime: 500, duration: 1000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedProgressAt: null })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      // No prior ABS-write snapshot -> compare positions: local 90% beats ABS 50%.
      mockRepo.findAudioProgressForBooks.mockResolvedValue(
        new Map([[10, { percentage: 90, updatedAt: new Date('2026-07-19T00:00:00Z'), revision: 3 }]]),
      );

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    });

    it('writes the resolved file and seconds when position is due and valid', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ progress: 0.5, currentTime: 500, duration: 1000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(new Map());

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 500, 50, null, new Date(5000));
      // status disabled -> no status derivation on the position path.
      expect(mockStatusService.updateManual).not.toHaveBeenCalled();
    });

    it('syncs the same-book read-along from the accepted position, in-file seconds of the containing file', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ progress: 0.75, currentTime: 1500, duration: 2000, lastUpdate: 9000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(
        new Map([
          [
            10,
            [
              { id: 501, format: 'mp3', durationSeconds: 1000 },
              { id: 502, format: 'mp3', durationSeconds: 1000 },
            ],
          ],
        ]),
      );
      mockRepo.findAudioProgressForBooks.mockResolvedValue(new Map());

      await makeService().sync(user);

      expect(mockBookService.syncEbookProgressForAudiobookPlayback).toHaveBeenCalledTimes(1);
      expect(mockBookService.syncEbookProgressForAudiobookPlayback).toHaveBeenCalledWith(user, 10, 502, 500, 75, new Date(9000));
    });

    it('does not sync the read-along when the position is not accepted', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ progress: 0.5, currentTime: 500, duration: 1000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(new Map());
      mockRepo.upsertAudioProgressGuarded.mockResolvedValue(null);

      await makeService().sync(user);

      expect(mockBookService.syncEbookProgressForAudiobookPlayback).not.toHaveBeenCalled();
    });

    it('passes the snapshot revision as the CAS base and the ABS lastUpdate as capturedAt', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      const syncedProgressAt = new Date('2026-07-19T00:00:00Z');
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ progress: 0.5, currentTime: 500, duration: 1000, lastUpdate: 9000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedProgressAt: syncedProgressAt })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(
        new Map([
          [
            10,
            {
              currentFileId: 501,
              positionSeconds: 100,
              percentage: 10,
              capturedAt: new Date(8000),
              updatedAt: syncedProgressAt,
              revision: 7,
            },
          ],
        ]),
      );

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 500, 50, 7, new Date(9000));
    });

    it('applies ABS when it is newer than a local change after the pull snapshot', async () => {
      mockRepo.findSettings.mockResolvedValue(positionSettings());
      const syncedProgressAt = new Date('2026-07-19T00:00:00Z');
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ lastUpdate: 9000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedProgressAt: syncedProgressAt })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(
        new Map([
          [
            10,
            {
              currentFileId: 501,
              positionSeconds: 400,
              percentage: 40,
              capturedAt: new Date(8000),
              updatedAt: new Date('2026-07-20T00:00:00Z'),
              revision: 8,
            },
          ],
        ]),
      );

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 500, 50, 8, new Date(9000));
    });

    it('skips a newer local change and marks it pending when push is enabled', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncStatus: false, syncPosition: true, pushPosition: true }));
      const syncedProgressAt = new Date('2026-07-19T00:00:00Z');
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ lastUpdate: 9000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedProgressAt: syncedProgressAt })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(
        new Map([
          [
            10,
            {
              currentFileId: 501,
              positionSeconds: 600,
              percentage: 60,
              capturedAt: new Date(10_000),
              updatedAt: new Date('2026-07-20T00:00:00Z'),
              revision: 8,
            },
          ],
        ]),
      );

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
      expect(mockRepo.updateBookState).toHaveBeenCalledWith(
        user.id,
        'item-1',
        expect.objectContaining({ pushPendingAt: expect.any(Date), lastSyncedProgressAt: syncedProgressAt }),
      );
    });
  });

  describe('push-aware pull guards', () => {
    const snapshotAt = new Date('2026-07-19T00:00:00Z');

    function arrange(options: { pushPosition: boolean; lastSyncedProgressAt: Date | null; local: Record<string, unknown>; mpLastUpdate?: number }) {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncStatus: false, syncPosition: true, pushPosition: options.pushPosition }));
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ lastUpdate: options.mpLastUpdate ?? 9000 })] });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10, lastSyncedProgressAt: options.lastSyncedProgressAt })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
      mockRepo.findAudioProgressForBooks.mockResolvedValue(
        new Map([
          [
            10,
            {
              currentFileId: 501,
              positionSeconds: 100,
              percentage: 10,
              capturedAt: new Date(8000),
              updatedAt: snapshotAt,
              revision: 3,
              ...options.local,
            },
          ],
        ]),
      );
    }

    function bookStatePatch(): Record<string, unknown> {
      const call = mockRepo.updateBookState.mock.calls.find(([, itemId, patch]) => itemId === 'item-1' && 'lastSyncedAt' in patch);
      return call![2];
    }

    it('does not advance the position watermark on a CAS miss, and marks the row pending when push is on', async () => {
      arrange({ pushPosition: true, lastSyncedProgressAt: null, local: {} });
      mockRepo.upsertAudioProgressGuarded.mockResolvedValue(undefined);

      await makeService().sync(user);

      const patch = bookStatePatch();
      expect(patch).not.toHaveProperty('lastSyncedPositionAbsUpdate');
      expect(patch).not.toHaveProperty('lastSyncedProgressAt');
      expect(patch.pushPendingAt).toBeInstanceOf(Date);
    });

    it('does not advance the position watermark on a CAS miss with push off either', async () => {
      arrange({ pushPosition: false, lastSyncedProgressAt: null, local: {} });
      mockRepo.upsertAudioProgressGuarded.mockResolvedValue(undefined);

      await makeService().sync(user);

      const patch = bookStatePatch();
      expect(patch).not.toHaveProperty('lastSyncedPositionAbsUpdate');
      expect(patch).not.toHaveProperty('pushPendingAt');
    });

    it('applies ABS when the local change has exactly the ABS timestamp (an ABS write, not newer local activity)', async () => {
      arrange({
        pushPosition: true,
        lastSyncedProgressAt: snapshotAt,
        local: { capturedAt: new Date(9000), updatedAt: new Date('2026-07-20T00:00:00Z') },
      });

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 500, 50, 3, new Date(9000));
      expect(bookStatePatch()).not.toHaveProperty('pushPendingAt');
    });

    it('on a first pull with push on, keeps a newer local row unsynced and pending instead of recording it as synced', async () => {
      arrange({ pushPosition: true, lastSyncedProgressAt: null, local: { percentage: 90, capturedAt: new Date(10_000) } });

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
      const patch = bookStatePatch();
      expect(patch.pushPendingAt).toBeInstanceOf(Date);
      expect(patch).not.toHaveProperty('lastSyncedProgressAt');
      expect(patch).not.toHaveProperty('lastSyncedPositionAbsUpdate');
    });

    it('on a first pull with push on, applies a newer ABS position even when the local percentage is higher', async () => {
      arrange({ pushPosition: true, lastSyncedProgressAt: null, local: { percentage: 90, capturedAt: new Date(8000) } });

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(1);
    });

    it('on a first pull with push off, keeps a newer local position that is less far along', async () => {
      arrange({ pushPosition: false, lastSyncedProgressAt: null, local: { percentage: 10, capturedAt: new Date(10_000) } });

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
      expect(bookStatePatch()).toMatchObject({ lastSyncedPositionAbsUpdate: 9000, lastSyncedProgressAt: snapshotAt });
    });

    it('on a first pull with push off, keeps an older local position that is further along and records the local row', async () => {
      arrange({ pushPosition: false, lastSyncedProgressAt: null, local: { percentage: 90, capturedAt: new Date(1000) } });

      await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
      expect(bookStatePatch()).toMatchObject({ lastSyncedPositionAbsUpdate: 9000, lastSyncedProgressAt: snapshotAt });
    });

    it('hands rows the hot tier marked pending to the debounced push', async () => {
      arrange({ pushPosition: true, lastSyncedProgressAt: null, local: { capturedAt: new Date(10_000) } });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ lastUpdate: 9000, progress: 0.5 })] });

      await makeService().sync(user, { hotInProgressOnly: true });

      expect(mockProgressPush.requestPush).toHaveBeenCalledWith(user.id, 10);
      expect(mockProgressPush.sweepPending).not.toHaveBeenCalled();
    });

    it('leaves pending rows of a full sync to its sweep', async () => {
      arrange({ pushPosition: true, lastSyncedProgressAt: null, local: { capturedAt: new Date(10_000) } });

      await makeService().sync(user);

      expect(mockProgressPush.requestPush).not.toHaveBeenCalled();
      expect(mockProgressPush.sweepPending).toHaveBeenCalledWith(user.id, 'not_excluded');
    });
  });

  describe('sharing the lock with position pushes', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('waits for an in-flight push instead of failing', async () => {
      mockClient.getMe.mockResolvedValue({ mediaProgress: [] });
      const coordinator = new AudiobookshelfSyncCoordinatorService();
      expect(coordinator.tryStartPush(user.id)).toBe(true);

      const running = makeService(coordinator).sync(user);
      await Promise.resolve();
      await Promise.resolve();
      expect(mockClient.getMe).not.toHaveBeenCalled();

      coordinator.endPush(user.id);
      await expect(running).resolves.toMatchObject({ failed: 0 });
      expect(mockClient.getMe).toHaveBeenCalledTimes(1);
    });

    it('fails with ConflictException only after the push outlasts the wait', async () => {
      vi.useFakeTimers();
      const coordinator = new AudiobookshelfSyncCoordinatorService();
      coordinator.tryStartPush(user.id);

      const running = makeService(coordinator).sync(user);
      const outcome = expect(running).rejects.toBeInstanceOf(ConflictException);
      await vi.advanceTimersByTimeAsync(AUDIOBOOKSHELF_SYNC_PUSH_WAIT_MS);

      await outcome;
      expect(mockClient.getMe).not.toHaveBeenCalled();
    });
  });

  it('runs the bounded pending-position sweep on full syncs only', async () => {
    const service = makeService();

    await service.sync(user);
    await service.sync(user, { hotInProgressOnly: true });

    expect(mockProgressPush.sweepPending).toHaveBeenCalledTimes(1);
    expect(mockProgressPush.sweepPending).toHaveBeenCalledWith(user.id, 'not_excluded');
  });

  describe('position skip warning dedupe', () => {
    function messagesContaining(spy: ReturnType<typeof vi.spyOn>, substring: string): number {
      return spy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes(substring)).length;
    }

    beforeEach(() => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncStatus: false, syncPosition: true }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ bookId: 10 })]);
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
    });

    it('warns once for the first invalid-duration occurrence, then logs identical repeats at debug', async () => {
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const debugSpy = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 0 })] });
      const service = makeService();

      await service.sync(user);
      await service.sync(user);

      expect(messagesContaining(warnSpy, 'invalid ABS duration')).toBe(1);
      expect(messagesContaining(debugSpy, 'invalid ABS duration')).toBe(1);
    });

    it('warns on first mismatch, dedupes identical repeats to debug, warns again when the mismatch changes, and resets after an applied position', async () => {
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const debugSpy = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const service = makeService();
      const counts = () => ({
        warn: messagesContaining(warnSpy, 'duration mismatch'),
        debug: messagesContaining(debugSpy, 'duration mismatch'),
      });

      // 1) First mismatch occurrence -> warn.
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 5000 })] });
      await service.sync(user);
      expect(counts()).toEqual({ warn: 1, debug: 0 });

      // 2) Identical repeat (same signature) -> debug, not another warn.
      await service.sync(user);
      expect(counts()).toEqual({ warn: 1, debug: 1 });

      // 3) The mismatch numbers change -> warns again.
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 6000 })] });
      await service.sync(user);
      expect(counts()).toEqual({ warn: 2, debug: 1 });

      // 4) Duration now within tolerance -> position is actually applied, clearing the dedupe key.
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 1000, currentTime: 500 })] });
      const result = await service.sync(user);
      expect(result.positionApplied).toBe(1);

      // 5) The original mismatch recurs -> warns again because the key was reset by the applied write.
      mockClient.getMe.mockResolvedValue({ mediaProgress: [makeMp({ duration: 5000 })] });
      await service.sync(user);
      expect(counts()).toEqual({ warn: 3, debug: 1 });
    });
  });

  describe('batched pre-loads (no per-book reads in the apply loop)', () => {
    function wireBooks(count: number) {
      const bookIds = Array.from({ length: count }, (_, i) => 100 + i);
      const progresses = bookIds.map((_, i) =>
        makeMp({ id: `mp-${i}`, libraryItemId: `item-${i}`, progress: 0.5, currentTime: 500, duration: 1000 }),
      );
      mockClient.getMe.mockResolvedValue({ mediaProgress: progresses });
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue(bookIds.map((bookId, i) => makeState({ absLibraryItemId: `item-${i}`, bookId })));
      mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(
        new Map(bookIds.map((bookId) => [bookId, [{ id: 500 + bookId, format: 'm4b', durationSeconds: 1000 }]])),
      );
      return bookIds;
    }

    it('reads audio files and audio position once per run for the whole due set', async () => {
      const bookIds = wireBooks(3);

      await makeService().sync(user);

      expect(mockRepo.findAudioFilesInPlayOrderForBooks).toHaveBeenCalledTimes(1);
      expect(mockRepo.findAudioFilesInPlayOrderForBooks).toHaveBeenCalledWith(bookIds);
      expect(mockRepo.findAudioProgressForBooks).toHaveBeenCalledTimes(1);
      expect(mockRepo.findAudioProgressForBooks).toHaveBeenCalledWith(user.id, bookIds);
      // Each book still applies its own status and position write.
      expect(mockStatusService.updateManual).toHaveBeenCalledTimes(3);
      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(3);
    });

    it('pre-loads only the books whose phase is due', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncStatus: true, syncPosition: false }));
      const bookIds = wireBooks(2);

      await makeService().sync(user);

      expect(mockStatusService.findOne).toHaveBeenCalledTimes(bookIds.length);
      expect(mockRepo.findAudioFilesInPlayOrderForBooks).toHaveBeenCalledWith([]);
      expect(mockRepo.findAudioProgressForBooks).toHaveBeenCalledWith(user.id, []);
    });

    it('derives each book status from its own fresh read, not a run-start snapshot', async () => {
      const bookIds = wireBooks(2);
      mockStatusService.findOne.mockResolvedValueOnce({ status: 'read' }).mockResolvedValueOnce({ status: 'unread' });

      await makeService().sync(user);

      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, bookIds[0], { status: 'rereading' });
      expect(mockStatusService.updateManual).toHaveBeenCalledWith(user.id, bookIds[1], { status: 'reading' });
    });

    it('keeps per-book error isolation when one book fails mid-loop', async () => {
      wireBooks(2);
      mockRepo.upsertAudioProgressGuarded.mockRejectedValueOnce(new Error('write failed'));

      const result = await makeService().sync(user);

      expect(result.failed).toBe(1);
      expect(result.positionApplied).toBe(1);
      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(2);
      expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-0', { syncError: 'write failed' });
    });

    it('drops the position write and its event when local playback wins the CAS race', async () => {
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncStatus: false, syncPosition: true }));
      wireBooks(1);
      mockRepo.upsertAudioProgressGuarded.mockResolvedValue(undefined);

      const result = await makeService().sync(user);

      expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledTimes(1);
      expect(result.positionApplied).toBe(0);
      expect(result.failed).toBe(0);
      expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
    });
  });

  describe('hot tier logging', () => {
    let logSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
      logSpy.mockRestore();
    });

    function syncLines(): string[] {
      return logSpy.mock.calls.map(([message]) => String(message)).filter((message) => message.startsWith('[abs.sync]'));
    }

    function wireInProgress() {
      const inProgress = makeMp({ id: 'mp-hot', libraryItemId: 'item-hot', isFinished: false, progress: 0.4, currentTime: 400 });
      mockClient.getMe.mockResolvedValue({ mediaProgress: [inProgress] });
    }

    it('logs start and end on the full poll even when nothing changed', async () => {
      await makeService().sync(user);

      expect(syncLines()).toEqual([expect.stringContaining('[abs.sync] [start]'), expect.stringContaining('[abs.sync] [end]')]);
    });

    it('logs nothing on a hot tick that changed nothing', async () => {
      wireInProgress();

      await makeService().sync(user, { hotInProgressOnly: true });

      expect(syncLines()).toEqual([]);
    });

    it('logs the end line on a hot tick that applied sessions', async () => {
      wireInProgress();
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ absLibraryItemId: 'item-hot', bookId: 77 })]);
      mockSessionsService.syncSessions.mockResolvedValue({ inserted: 2, updated: 0 });

      await makeService().sync(user, { hotInProgressOnly: true, warmSessions: true });

      expect(syncLines()).toEqual([expect.stringContaining('[abs.sync] [end]')]);
      expect(syncLines()[0]).toContain('sessionsApplied=2');
    });

    it('asks for a quiet session ingest on a warm hot tick but not on the full poll', async () => {
      wireInProgress();
      mockRepo.findSettings.mockResolvedValue(makeSettings({ syncSessions: true }));
      mockRepo.findSyncableBookStatesByAbsItemIds.mockResolvedValue([makeState({ absLibraryItemId: 'item-hot', bookId: 77 })]);

      await makeService().sync(user, { hotInProgressOnly: true, warmSessions: true });
      expect(mockSessionsService.syncSessions).toHaveBeenCalledWith(user, expect.anything(), { quiet: true });

      mockSessionsService.syncSessions.mockClear();
      await makeService().sync(user);
      expect(mockSessionsService.syncSessions).toHaveBeenCalledWith(user, expect.anything(), { quiet: false });
    });
  });
});

describe('AudiobookshelfSyncService.pullPositionNow', () => {
  const written = { currentFileId: 501, positionSeconds: 500, updatedAt: new Date('2026-07-20T00:00:00Z'), capturedAt: new Date(5000), revision: 8 };
  const newerLocal = {
    currentFileId: 501,
    positionSeconds: 900,
    percentage: 90,
    capturedAt: new Date(9000),
    updatedAt: new Date(9000),
    revision: 7,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRepo.updateBookState.mockResolvedValue(undefined);
    mockRepo.findAudioFilesInPlayOrderForBooks.mockResolvedValue(new Map([[10, [{ id: 501, format: 'm4b', durationSeconds: 1000 }]]]));
    mockRepo.findAudioProgressForBooks.mockResolvedValue(new Map([[10, newerLocal]]));
    mockRepo.upsertAudioProgressGuarded.mockResolvedValue(written);
  });

  it('applies an older Audiobookshelf position over a newer local one and advances the watermarks', async () => {
    const mp = makeMp({ currentTime: 500, duration: 1000, lastUpdate: 5000 });

    await expect(makeService().pullPositionNow(user, { absLibraryItemId: 'item-1', bookId: 10 }, mp)).resolves.toEqual({
      applied: true,
      reason: 'applied',
    });

    expect(mockRepo.upsertAudioProgressGuarded).toHaveBeenCalledWith(user.id, 10, 501, 500, 50, 7, new Date(5000));
    expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-1', {
      lastSyncedAt: expect.any(Date),
      syncError: null,
      lastSyncedPositionAbsUpdate: 5000,
      lastSyncedProgressAt: written.updatedAt,
    });
    expect(mockAchievementEvents.emit).toHaveBeenCalledWith(
      ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
      expect.objectContaining({ userId: user.id, bookId: 10, source: 'audiobookshelf' }),
    );
  });

  it('keeps the duration guard and leaves the watermark alone when it refuses', async () => {
    const mp = makeMp({ currentTime: 500, duration: 5000, lastUpdate: 5000 });

    await expect(makeService().pullPositionNow(user, { absLibraryItemId: 'item-1', bookId: 10 }, mp)).resolves.toEqual({
      applied: false,
      reason: 'duration_mismatch',
    });

    expect(mockRepo.upsertAudioProgressGuarded).not.toHaveBeenCalled();
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
    expect(mockRepo.updateBookState).toHaveBeenCalledWith(user.id, 'item-1', { lastSyncedAt: expect.any(Date), syncError: null });
  });

  it('keeps the write race guard against playback that lands mid-apply', async () => {
    mockRepo.upsertAudioProgressGuarded.mockResolvedValue(null);

    await expect(makeService().pullPositionNow(user, { absLibraryItemId: 'item-1', bookId: 10 }, makeMp())).resolves.toEqual({
      applied: false,
      reason: 'write_race',
    });
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
    expect(mockBookService.syncEbookProgressForAudiobookPlayback).not.toHaveBeenCalled();
  });
});
