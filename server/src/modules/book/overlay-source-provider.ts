/**
 * Extension seam for the media-overlay source that ebook <-> audiobook progress sync maps through.
 *
 * Sync uses the book's read-along EPUB when it has one. A resolver may offer another source for a
 * book without one: a file whose zip holds the same SMIL and marked-up XHTML. With no resolver
 * registered sync behaves exactly as it does without this seam.
 */
export const OVERLAY_SOURCE_RESOLVER = Symbol('OVERLAY_SOURCE_RESOLVER');

/** The sync file shape `BookRepository.findAudioEbookProgressSyncFiles` returns. */
export interface OverlaySourceCandidate {
  id: number;
  absolutePath: string;
  format: string | null;
  role: string;
  sortOrder: number | null;
  durationSeconds: number | null;
  mediaOverlayAvailable: boolean;
  mediaOverlayDurationSeconds: number | null;
}

export interface OverlaySourceResolver {
  /** One of `files` to read the overlay from (returned with `mediaOverlayAvailable: true`), or null. */
  resolveOverlaySource<T extends OverlaySourceCandidate>(userId: number, bookId: number, files: readonly T[]): Promise<T | null>;
}

/**
 * The generated read-aloud timeline's cache key. The edition-sync hash refresh rewrites a job's
 * `sourceHashes` in place, so the job id alone would keep a stale timeline. The map's tracks are
 * left out: they are large and only change with a new output, which `outputHash` already names.
 */
export function generatedTimelineKey(
  source: { id: string; input: { sourceHashes: Record<string, string | null> }; map: { outputHash: string } | null },
  file: { fileHash: string | null },
  audioFiles: readonly { id: number; fileHash: string | null; durationSeconds: number | null }[],
): string {
  return JSON.stringify([
    source.id,
    source.input.sourceHashes,
    source.map?.outputHash,
    file.fileHash,
    audioFiles.map(({ id, fileHash, durationSeconds }) => [id, fileHash, durationSeconds]),
  ]);
}
