import { Logger } from '@nestjs/common';
import { checkEditionSyncSources } from './edition-sync-source-check';
vi.mock('./edition-sync-source-check', () => ({ checkEditionSyncSources: vi.fn() }));
import { assert, describe, expect, it, vi } from 'vitest';

import { EDITION_SYNC_CLEAR_BATCH_SIZE } from './edition-sync.constants';
import { EditionSyncQueueService } from './edition-sync-queue.service';

function setup() {
  vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: true });
  const repo = {
    isServerEnabled: vi.fn().mockResolvedValue(true),
    findNextQueuedBook: vi.fn().mockResolvedValue({ bookId: 4, pinned: true }),
    findIndexRow: vi.fn().mockResolvedValue(null),
    claimIndexRow: vi.fn().mockResolvedValue({ bookId: 4, status: 'running' }),
    flagRecheck: vi.fn(),
    clearRecheck: vi.fn().mockResolvedValue(undefined),
    markStale: vi.fn().mockResolvedValue(true),
    findUnused: vi.fn().mockResolvedValue([]),
    deleteUnusedIndexRow: vi.fn().mockResolvedValue(true),
    refreshReadAloudJobHashes: vi.fn().mockResolvedValue([]),
  };
  const indexStore = {
    checkContent: vi.fn().mockResolvedValue('content_changed'),
    verifyProvenance: vi.fn().mockResolvedValue({ valid: true }),
    removeIndexFile: vi.fn(async (_bookId: number, _path: string, removeRow: () => Promise<boolean>) => ((await removeRow()) ? 1000 : null)),
  };
  const workspace = {
    dir: vi.fn((id: string) => `/work/${id}`),
    remove: vi.fn().mockResolvedValue(undefined),
    inspect: vi.fn().mockResolvedValue(null),
  };
  const overlaySource = { invalidateBook: vi.fn() };
  const jobChanges = { notify: vi.fn() };
  const service = new EditionSyncQueueService(repo as never, indexStore as never, workspace as never, overlaySource as never, jobChanges as never);
  return { service, repo, indexStore, workspace, overlaySource, jobChanges };
}

describe('EditionSyncQueueService.claimNext', () => {
  it('claims the next book under a fresh worker job id', async () => {
    const { service, repo } = setup();
    const claim = await service.claimNext({ pinnedOnly: true });
    expect(repo.findNextQueuedBook).toHaveBeenCalledWith({ pinnedOnly: true });
    expect(claim).toMatchObject({ bookId: 4, pinned: true });
    assert(claim && claim !== 'contended');
    expect(claim?.workerJobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(repo.claimIndexRow).toHaveBeenCalledWith(4, claim?.workerJobId, expect.any(Date), null, { pinnedOnly: true });
  });

  it('tells the Jobs area a build started, and nothing when the claim lost the race', async () => {
    const { service, repo, jobChanges } = setup();
    await service.claimNext({ pinnedOnly: true });
    expect(jobChanges.notify).toHaveBeenCalledWith({ type: 'edition-sync', ownerId: null, state: true });
    jobChanges.notify.mockClear();
    repo.claimIndexRow.mockResolvedValue(null);
    await expect(service.claimNext({ pinnedOnly: true })).resolves.toBe('contended');
    expect(repo.claimIndexRow).toHaveBeenCalledTimes(4);
    expect(jobChanges.notify).not.toHaveBeenCalled();
  });

  it('claims without the Jobs area', async () => {
    const { repo, indexStore, workspace, overlaySource } = setup();
    const service = new EditionSyncQueueService(repo as never, indexStore as never, workspace as never, overlaySource as never);
    await expect(service.claimNext({ pinnedOnly: true })).resolves.toMatchObject({ bookId: 4 });
  });

  it('reuses the previous job id while its work folder exists, so the worker resumes', async () => {
    const { service, repo, workspace } = setup();
    repo.findIndexRow.mockResolvedValue({ bookId: 4, status: 'stale', workerJobId: 'old-job' });
    workspace.inspect.mockResolvedValue({ isDirectory: () => true });
    await expect(service.claimNext({ pinnedOnly: false })).resolves.toMatchObject({ workerJobId: 'old-job' });
  });

  it.each([
    { status: 'stale', invalidatedReason: 'audio_changed' },
    { status: 'failed', invalidatedReason: 'files_changed' },
    { status: 'stale', invalidatedReason: 'interrupted', filesChangedAt: new Date(2000), lastAttemptAt: new Date(1000) },
  ])('discards changed source work before replacing its job id: %o', async (row) => {
    const { service, repo, workspace } = setup();
    repo.findIndexRow.mockResolvedValue({ bookId: 4, workerJobId: 'old-job', ...row });
    workspace.inspect.mockResolvedValue({ isDirectory: () => true });
    const claim = await service.claimNext({ pinnedOnly: false });
    assert(claim && claim !== 'contended');
    expect(claim?.workerJobId).not.toBe('old-job');
    expect(workspace.remove).toHaveBeenCalledWith('old-job');
    expect(workspace.remove.mock.invocationCallOrder[0]).toBeLessThan(repo.claimIndexRow.mock.invocationCallOrder[0]);
  });

  it('starts fresh when the old folder is gone', async () => {
    const { service, repo } = setup();
    repo.findIndexRow.mockResolvedValue({ bookId: 4, status: 'failed', workerJobId: 'old-job' });
    const claim = await service.claimNext({ pinnedOnly: false });
    assert(claim && claim !== 'contended');
    expect(claim?.workerJobId).not.toBe('old-job');
  });

  it('rechecks the queue after a lost claim and returns null when it is empty', async () => {
    const { service, repo } = setup();
    repo.claimIndexRow.mockResolvedValueOnce(null);
    await expect(service.claimNext({ pinnedOnly: false })).resolves.toMatchObject({ bookId: 4 });
    repo.findNextQueuedBook.mockResolvedValueOnce(null);
    await expect(service.claimNext({ pinnedOnly: false })).resolves.toBeNull();
  });
});

describe('EditionSyncQueueService.ensureValid', () => {
  it('keeps a ready index that matches its files and clears a recheck flag', async () => {
    const { service, repo } = setup();
    repo.findIndexRow.mockResolvedValue({ bookId: 4, status: 'ready', invalidatedAt: new Date() });
    await expect(service.ensureValid(4)).resolves.toBe(true);
    expect(repo.clearRecheck).toHaveBeenCalledWith(4);
  });

  it('marks a changed book stale so it is queued again', async () => {
    const { service, repo, overlaySource, jobChanges } = setup();
    repo.findIndexRow.mockResolvedValue({ bookId: 4, status: 'ready', invalidatedAt: null });
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'audio_changed' });
    await expect(service.ensureValid(4)).resolves.toBe(false);
    expect(repo.markStale).toHaveBeenCalledWith(4, 'audio_changed', undefined);
    expect(overlaySource.invalidateBook).toHaveBeenCalledWith(4);
    expect(jobChanges.notify).toHaveBeenCalledWith({ type: 'edition-sync', ownerId: null, state: true });
  });

  it('is false without a ready row and does not verify', async () => {
    const { service, indexStore } = setup();
    await expect(service.ensureValid(4)).resolves.toBe(false);
    expect(indexStore.verifyProvenance).not.toHaveBeenCalled();
  });
});

describe('EditionSyncQueueService.clearUnused', () => {
  it('deletes files and rows in batches that advance by book id, counting freed bytes', async () => {
    const { service, repo, indexStore, jobChanges } = setup();
    const fullBatch = Array.from({ length: EDITION_SYNC_CLEAR_BATCH_SIZE }, (_, i) => ({
      bookId: i + 1,
      status: 'ready',
      indexPath: `/lib/${i + 1}.bookorbit-timings`,
      indexBytes: 1000,
      workerJobId: null,
    }));
    repo.findUnused
      .mockResolvedValueOnce(fullBatch)
      .mockResolvedValueOnce([{ bookId: 900, status: 'failed', indexPath: null, indexBytes: null, workerJobId: 'job' }]);

    await expect(service.clearUnused()).resolves.toEqual({
      deleted: EDITION_SYNC_CLEAR_BATCH_SIZE + 1,
      freedBytes: EDITION_SYNC_CLEAR_BATCH_SIZE * 1000,
    });
    expect(repo.findUnused).toHaveBeenNthCalledWith(2, EDITION_SYNC_CLEAR_BATCH_SIZE, EDITION_SYNC_CLEAR_BATCH_SIZE);
    expect(indexStore.removeIndexFile).toHaveBeenCalledTimes(EDITION_SYNC_CLEAR_BATCH_SIZE);
    expect(indexStore.removeIndexFile.mock.invocationCallOrder[0]).toBeLessThan(repo.deleteUnusedIndexRow.mock.invocationCallOrder[0]);
    expect(repo.deleteUnusedIndexRow).toHaveBeenCalledWith(900, { status: 'failed', indexPath: null });
    expect(jobChanges.notify).toHaveBeenCalledTimes(1);
  });

  it('keeps going after a file removal fails following row deletion', async () => {
    const { service, repo, indexStore } = setup();
    repo.findUnused.mockResolvedValueOnce([
      { bookId: 1, status: 'ready', indexPath: '/a', indexBytes: 5, workerJobId: null },
      { bookId: 2, status: 'ready', indexPath: '/b', indexBytes: 5, workerJobId: null },
    ]);
    indexStore.removeIndexFile
      .mockImplementationOnce(async (_bookId, _path, removeRow) => {
        await removeRow();
        throw new Error('EACCES');
      })
      .mockImplementationOnce(async (_bookId, _path, removeRow) => ((await removeRow()) ? 5 : null));

    await expect(service.clearUnused()).resolves.toEqual({ deleted: 1, freedBytes: 5 });
    expect(repo.deleteUnusedIndexRow).toHaveBeenCalledTimes(2);
    expect(repo.deleteUnusedIndexRow).toHaveBeenCalledWith(2, { status: 'ready', indexPath: '/b' });
  });
  it('does not count or invalidate a row that was claimed or pinned during deletion', async () => {
    const { service, repo, indexStore, overlaySource, jobChanges } = setup();
    repo.findUnused.mockResolvedValueOnce([{ bookId: 1, status: 'ready', indexPath: '/a' }]);
    repo.deleteUnusedIndexRow.mockResolvedValue(false);
    expect(await service.clearUnused()).toEqual({ deleted: 0, freedBytes: 0 });
    expect(overlaySource.invalidateBook).not.toHaveBeenCalled();
    expect(indexStore.removeIndexFile).toHaveBeenCalledWith(1, '/a', expect.any(Function));
    expect(jobChanges.notify).not.toHaveBeenCalled();
  });
});

describe('content recheck budget', () => {
  it('keeps metadata-only sources ready and leaves the next row flagged when budget is spent', async () => {
    const { service, repo, indexStore } = setup();
    repo.findIndexRow.mockResolvedValue({ status: 'ready', invalidatedAt: new Date(), provenance: {} });
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'audio_changed', canCheckContent: true });
    indexStore.checkContent.mockResolvedValue('metadata_only');
    const budget = { deadline: Date.now() + 10_000 };
    expect(await service.ensureValid(4, budget)).toBe(true);
    budget.deadline = Date.now();
    expect(await service.ensureValid(5, budget)).toBe(false);
    expect(indexStore.checkContent).toHaveBeenCalledTimes(1);
    expect(repo.markStale).not.toHaveBeenCalled();
    expect(repo.clearRecheck).not.toHaveBeenCalled();
  });
  it('stays valid and skips the hash refresh when the reread after a metadata-only check fails', async () => {
    const { service, repo, indexStore } = setup();
    const provenance = { audio: [{ bookFileId: 9, order: 0, fileHash: 'new', audioFingerprint: 'fp', provenHashes: ['old'] }] };
    repo.findIndexRow.mockResolvedValueOnce({ status: 'ready', provenance }).mockRejectedValueOnce(new Error('connection reset'));
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'audio_changed', canCheckContent: true });
    indexStore.checkContent.mockResolvedValue('metadata_only');
    const warn = vi.spyOn(Logger.prototype, 'warn');
    try {
      await expect(service.ensureValid(4, { deadline: Date.now() + 10_000 })).resolves.toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[edition_sync\.refresh_read_aloud_hashes\] \[fail\] bookId=4 durationMs=\d+ errorClass=Error error="connection reset"/,
        ),
      );
    } finally {
      warn.mockRestore();
    }
    expect(repo.findIndexRow).toHaveBeenCalledTimes(2);
    expect(repo.refreshReadAloudJobHashes).not.toHaveBeenCalled();
    expect(repo.markStale).not.toHaveBeenCalled();
  });
  it('marks failed content checks stale', async () => {
    const { service, repo } = setup();
    repo.findIndexRow.mockResolvedValue({ status: 'ready', provenance: {} });
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'epub_changed', canCheckContent: true });
    expect(await service.ensureValid(4, { deadline: Date.now() + 10_000 })).toBe(false);
    expect(repo.markStale).toHaveBeenCalledWith(4, 'epub_changed', {});
  });
});

describe('content check races and coverage', () => {
  it('reflags a retry without staling the current capture', async () => {
    const { service, repo, indexStore } = setup();
    const row = { status: 'ready', invalidatedAt: new Date(1000), provenance: {} };
    repo.findIndexRow.mockResolvedValue(row);
    repo.flagRecheck.mockImplementation((_bookId, retry) => {
      if (retry) row.invalidatedAt = new Date();
      return Promise.resolve();
    });
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'epub_changed', canCheckContent: true } as never);
    indexStore.checkContent.mockResolvedValue('retry' as never);
    expect(await service.ensureValid(4, { deadline: Date.now() + 10_000 })).toBe(false);
    expect(repo.markStale).not.toHaveBeenCalled();
    expect(repo.flagRecheck).toHaveBeenCalledWith(4, true);
    expect(row.status).toBe('ready');
    expect(row.invalidatedAt.getTime()).toBeGreaterThan(1000);
  });
  it('stales an uncovered change immediately without budget', async () => {
    const { service, repo, indexStore } = setup();
    const provenance = {};
    repo.findIndexRow.mockResolvedValue({ status: 'ready', provenance });
    vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'epub_changed', canCheckContent: false } as never);
    const budget = { deadline: 0 };
    expect(await service.ensureValid(4, budget)).toBe(false);
    expect(repo.markStale).toHaveBeenCalledWith(4, 'epub_changed', provenance);
    expect(indexStore.checkContent).not.toHaveBeenCalled();
    expect(repo.flagRecheck).not.toHaveBeenCalled();
    expect(budget.deadline).toBe(0);
  });
});

it.each([true, false])('logs the guarded stale outcome: %s', async (stale) => {
  const { service, repo } = setup();
  repo.findIndexRow.mockResolvedValue({ status: 'ready', provenance: {} });
  repo.markStale.mockResolvedValue(stale);
  vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'epub_changed' });
  const log = vi.spyOn(Logger.prototype, 'log');
  try {
    await service.ensureValid(4);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`stale=${stale}`));
  } finally {
    log.mockRestore();
  }
});

it('defaults book-state reads to no content budget', async () => {
  const { service, repo, indexStore } = setup();
  repo.findIndexRow.mockResolvedValue({ status: 'ready', provenance: {} });
  vi.mocked(checkEditionSyncSources).mockResolvedValue({ valid: false, reason: 'epub_changed', canCheckContent: true });
  expect(await service.ensureValid(4)).toBe(false);
  expect(indexStore.checkContent).not.toHaveBeenCalled();
  expect(repo.flagRecheck).toHaveBeenCalledWith(4);
});

it('clears only the rows the repository reports unused, whatever the server switch', async () => {
  const { service, repo, indexStore } = setup();
  repo.isServerEnabled.mockResolvedValue(false);
  repo.findUnused.mockResolvedValueOnce([{ bookId: 3, status: 'ready', indexPath: '/c', indexBytes: 7, workerJobId: null }]);
  indexStore.removeIndexFile.mockImplementationOnce(async (_bookId, _path, removeRow) => ((await removeRow()) ? 7 : null));
  await expect(service.clearUnused()).resolves.toEqual({ deleted: 1, freedBytes: 7 });
  expect(repo.deleteUnusedIndexRow).toHaveBeenCalledTimes(1);
  expect(repo.deleteUnusedIndexRow).toHaveBeenCalledWith(3, { status: 'ready', indexPath: '/c' });
  expect(repo.isServerEnabled).not.toHaveBeenCalled();
});
