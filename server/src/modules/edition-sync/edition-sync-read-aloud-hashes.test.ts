import { PgDialect } from 'drizzle-orm/pg-core';
import type { EditionSyncProvenance, EditionSyncProvenanceFile } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import { checkEditionSyncSources } from './edition-sync-source-check';
import { EditionSyncQueueService } from './edition-sync-queue.service';
import { carryProvenHashes, provenHashesAfter, refreshReadAloudJobHashes } from './edition-sync-read-aloud-hashes';
import { EditionSyncRepository } from './edition-sync.repository';

vi.mock('./edition-sync-source-check', () => ({ checkEditionSyncSources: vi.fn() }));

const file = (bookFileId: number, fileHash: string | null): EditionSyncProvenanceFile => ({
  bookFileId,
  path: `/b/${bookFileId}`,
  sizeBytes: 1,
  mtimeMs: 1,
  fileHash,
});

function provenance(audioHash: string, provenHashes?: string[], audioFingerprint: string | null = 'audio-fp') {
  return {
    version: 1,
    bookId: 4,
    epub: { ...file(1, 'epub'), chapterFingerprint: 'epub-fp' },
    audio: [
      { ...file(2, audioHash), order: 0, ...(audioFingerprint ? { audioFingerprint } : {}), ...(provenHashes ? { provenHashes } : {}) },
      { ...file(3, 'a3'), order: 1, audioFingerprint: 'a3-fp' },
    ],
  } as unknown as EditionSyncProvenance;
}

/** Mirrors `checkContent`: a metadata-only check moves the stored file onto the current hash. */
function metadataOnlyCheck(stored: EditionSyncProvenance, current: string): EditionSyncProvenance {
  const refreshed = structuredClone(stored);
  Object.assign(refreshed.audio[0]!, { fileHash: current }, provenHashesAfter(stored.audio[0]!, current));
  return refreshed;
}

function setup(outcome: 'valid' | 'metadata_only' | 'content_changed' | 'retry', before: EditionSyncProvenance, after = before) {
  vi.mocked(checkEditionSyncSources).mockResolvedValue(
    outcome === 'valid' ? { valid: true } : { valid: false, reason: 'audio_changed', canCheckContent: true },
  );
  const repo = {
    findIndexRow: vi.fn().mockResolvedValueOnce({ status: 'ready', provenance: before }).mockResolvedValue({ status: 'ready', provenance: after }),
    refreshReadAloudJobHashes: vi.fn().mockResolvedValue([{ jobId: 'job-1', audio: 1 }]),
    flagRecheck: vi.fn(),
    clearRecheck: vi.fn(),
    markStale: vi.fn().mockResolvedValue(true),
  };
  const indexStore = { checkContent: vi.fn().mockResolvedValue(outcome) };
  const overlaySource = { invalidateBook: vi.fn() };
  const service = new EditionSyncQueueService(repo as never, indexStore as never, {} as never, overlaySource as never);
  return { service, repo };
}

const budget = () => ({ deadline: Date.now() + 10_000 });

describe('read-aloud job hashes after a metadata-only change', () => {
  it('remembers every proven earlier hash, newest last, without the current one', () => {
    expect(provenHashesAfter(file(2, 'h1'), 'h2')).toEqual({ provenHashes: ['h1'] });
    expect(provenHashesAfter({ ...file(2, 'h1'), provenHashes: ['h0', 'h2'] }, 'h2')).toEqual({ provenHashes: ['h0', 'h1'] });
    expect(provenHashesAfter({ ...file(2, 'h1'), provenHashes: ['h1', 'h0'] }, 'h2')).toEqual({ provenHashes: ['h0', 'h1'] });
    const long = provenHashesAfter({ ...file(2, 'h9'), provenHashes: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8'] }, 'h10');
    expect(long.provenHashes).toEqual(['h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9']);
  });

  it('carries a job that missed the first refresh to the hash of a second rapid save', async () => {
    const captured = provenance('h0');
    const first = metadataOnlyCheck(captured, 'h1');
    const one = setup('metadata_only', captured, first);
    one.repo.refreshReadAloudJobHashes.mockRejectedValue(new Error('db down'));
    await expect(one.service.ensureValid(4, budget())).resolves.toBe(true);

    const second = metadataOnlyCheck(first, 'h2');
    const two = setup('metadata_only', first, second);
    await expect(two.service.ensureValid(4, budget())).resolves.toBe(true);
    expect(two.repo.refreshReadAloudJobHashes).toHaveBeenCalledWith(4, [{ id: 2, current: 'h2', earlier: ['h0', 'h1'] }]);
  });

  it('recovers after a failed refresh on a later check that finds the files valid', async () => {
    const refreshed = metadataOnlyCheck(provenance('h0'), 'h1');
    const { service, repo } = setup('valid', refreshed);
    await expect(service.ensureValid(4, budget())).resolves.toBe(true);
    expect(repo.refreshReadAloudJobHashes).toHaveBeenCalledWith(4, [{ id: 2, current: 'h1', earlier: ['h0'] }]);
  });

  it.each(['content_changed', 'retry'] as const)('never refreshes on %s', async (outcome) => {
    const stored = metadataOnlyCheck(provenance('h0'), 'h1');
    const { service, repo } = setup(outcome, stored);
    await expect(service.ensureValid(4, budget())).resolves.toBe(false);
    expect(repo.refreshReadAloudJobHashes).not.toHaveBeenCalled();
  });

  it('makes no query in the steady state, nor for a file without a content fingerprint', async () => {
    const { service, repo } = setup('valid', provenance('h0'));
    await expect(service.ensureValid(4, budget())).resolves.toBe(true);
    const unfingerprinted = { refreshReadAloudJobHashes: vi.fn() };
    await refreshReadAloudJobHashes(unfingerprinted, { log: vi.fn(), warn: vi.fn() }, 4, provenance('h1', ['h0'], null));
    expect(repo.refreshReadAloudJobHashes).not.toHaveBeenCalled();
    expect(unfingerprinted.refreshReadAloudJobHashes).not.toHaveBeenCalled();
  });

  it('stays quiet when every job is current', async () => {
    const repo = { refreshReadAloudJobHashes: vi.fn().mockResolvedValue([]) };
    const logger = { log: vi.fn(), warn: vi.fn() };
    await refreshReadAloudJobHashes(repo, logger, 4, provenance('h1', ['h0']));
    expect(repo.refreshReadAloudJobHashes).toHaveBeenCalledOnce();
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('logs the end of a refresh that changed a job', async () => {
    const repo = { refreshReadAloudJobHashes: vi.fn().mockResolvedValue([{ jobId: 'j1', audio: 1 }]) };
    const logger = { log: vi.fn(), warn: vi.fn() };
    await refreshReadAloudJobHashes(repo, logger, 4, provenance('h1', ['h0']));
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringMatching(/^\[edition_sync\.refresh_read_aloud_hashes\] \[end\] bookId=4 durationMs=\d+ files=1 jobs=1 changed=1 - /),
    );
  });

  it('logs a failure without failing the check', async () => {
    const { service, repo } = setup('valid', provenance('h1', ['h0']));
    repo.refreshReadAloudJobHashes.mockRejectedValue(new Error('db "down"'));
    const warn = vi.spyOn(service['logger'], 'warn');
    await expect(service.ensureValid(4, budget())).resolves.toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[edition_sync.refresh_read_aloud_hashes] [fail] bookId=4 durationMs='));
  });

  it('updates the newest completed job of each output file, only from a proven earlier hash', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new EditionSyncRepository({ execute } as never);
    const proven = [{ id: 2, current: 'h2', earlier: ['h0', 'h1'] }];
    await expect(repo.refreshReadAloudJobHashes(4, proven)).resolves.toEqual([]);
    const { sql, params } = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    const text = sql.replace(/\s+/g, ' ');
    expect(text).toContain(
      "SELECT DISTINCT ON (j.output_file_id) j.id, j.input FROM read_aloud_jobs j WHERE j.book_id = $3 AND j.output_file_id IS NOT NULL AND j.status IN ('completed', 'completed_with_warnings') ORDER BY j.output_file_id, j.completed_at DESC, j.id DESC",
    );
    expect(text).toContain('f.file_hash = p.current');
    expect(text).toContain("jobs.input->'sourceHashes'->>(p.id::text) IS DISTINCT FROM p.current");
    expect(text).toContain("p.earlier @> jsonb_build_array(jobs.input->'sourceHashes'->>(p.id::text))");
    expect(text).toContain('FROM stale WHERE j.id = stale.id');
    expect(text).not.toContain('audio_source_map');
    expect(params).toEqual([JSON.stringify(proven), 4, 4]);
  });
});

describe('carryProvenHashes', () => {
  const carried = (previous: EditionSyncProvenance, next: EditionSyncProvenance) =>
    carryProvenHashes(previous, next).audio.map((entry) => entry.provenHashes);

  it('carries earlier hashes for a file with the same id and audio fingerprint', () => {
    expect(carried(provenance('h1', ['h0']), provenance('h2'))).toEqual([['h0', 'h1'], undefined]);
  });

  it('drops them when the audio fingerprint changed', () => {
    expect(carried(provenance('h1', ['h0']), provenance('h2', undefined, 'other-fp'))).toEqual([undefined, undefined]);
  });

  it('drops them when the file id changed', () => {
    const next = provenance('h2');
    next.audio[0]!.bookFileId = 9;
    expect(carried(provenance('h1', ['h0']), next)).toEqual([undefined, undefined]);
  });

  it('caps the carried hashes at eight', () => {
    const earlier = Array.from({ length: 10 }, (_, index) => `h${index}`);
    expect(carried(provenance('current-old', earlier), provenance('h2'))[0]).toEqual(['h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9', 'current-old']);
  });

  it('excludes the current hash', () => {
    expect(carried(provenance('h1', ['h2', 'h0']), provenance('h2'))[0]).toEqual(['h0', 'h1']);
  });

  it('carries nothing without a previous index', () => {
    expect(carryProvenHashes(null, provenance('h2')).audio.map((entry) => entry.provenHashes)).toEqual([undefined, undefined]);
  });
});
