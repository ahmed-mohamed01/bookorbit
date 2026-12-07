import type { Logger } from '@nestjs/common';
import type { EditionSyncProvenance, EditionSyncProvenanceFile } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { EditionSyncRepository } from './edition-sync.repository';

const EVENT = 'edition_sync.refresh_read_aloud_hashes';
const PROVEN_HASH_LIMIT = 8;

export type ProvenReadAloudFile = { id: number; current: string; earlier: string[] };

/**
 * The hashes a metadata-only check has proven carry this file's indexed content, kept on the DB
 * provenance so a read-aloud job that recorded any of them can be caught up later, whenever it ran.
 */
export function provenHashesAfter(previous: EditionSyncProvenanceFile, current: string | null): Pick<EditionSyncProvenanceFile, 'provenHashes'> {
  const hashes = [...(previous.provenHashes ?? []), previous.fileHash].filter((hash): hash is string => !!hash && hash !== current);
  return { provenHashes: hashes.filter((hash, index) => hashes.lastIndexOf(hash) === index).slice(-PROVEN_HASH_LIMIT) };
}

/**
 * Keeps proof across a re-index: an audio file with the same id and content fingerprint as before keeps
 * the earlier hashes, so a read-aloud made before the re-index can still be caught up.
 */
export function carryProvenHashes(previous: EditionSyncProvenance | null | undefined, next: EditionSyncProvenance): EditionSyncProvenance {
  const before = new Map((previous?.audio ?? []).map((file) => [file.bookFileId, file]));
  return {
    ...next,
    audio: next.audio.map((file) => {
      const earlier = before.get(file.bookFileId);
      const carried =
        earlier?.audioFingerprint && earlier.audioFingerprint === file.audioFingerprint ? provenHashesAfter(earlier, file.fileHash).provenHashes : [];
      return { ...file, provenHashes: carried?.length ? carried : undefined };
    }),
  };
}

/**
 * Upstream maps a generated read-aloud onto the audiobook only while every audio hash matches the job
 * that made it, and a metadata save rewrites the hash. Moves each output file's newest completed job
 * from a proven earlier hash to the file's current one. Costs nothing for a book with no proven hashes.
 */
export async function refreshReadAloudJobHashes(
  repo: Pick<EditionSyncRepository, 'refreshReadAloudJobHashes'>,
  logger: Pick<Logger, 'log' | 'warn'>,
  bookId: number,
  provenance: EditionSyncProvenance | null | undefined,
): Promise<void> {
  const proven = provenFiles(provenance);
  if (proven.length === 0) return;
  const started = Date.now();
  try {
    const jobs = await repo.refreshReadAloudJobHashes(bookId, proven);
    const changed = jobs.reduce((sum, job) => sum + job.audio, 0);
    // Runs on every book state read, so only a refresh that changed a job is logged.
    if (changed === 0) return;
    logger.log(
      `[${EVENT}] [end] bookId=${bookId} durationMs=${Date.now() - started} files=${proven.length} jobs=${jobs.length} changed=${changed} - read-aloud job hashes refreshed`,
    );
  } catch (error) {
    logger.warn(
      `[${EVENT}] [fail] bookId=${bookId} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - read-aloud job hashes not refreshed`,
    );
  }
}

function provenFiles(provenance: EditionSyncProvenance | null | undefined): ProvenReadAloudFile[] {
  return (provenance?.audio ?? []).flatMap((file) => {
    const earlier = (file.provenHashes ?? []).filter((hash) => hash !== file.fileHash);
    return file.fileHash && file.audioFingerprint && earlier.length > 0 ? [{ id: file.bookFileId, current: file.fileHash, earlier }] : [];
  });
}
