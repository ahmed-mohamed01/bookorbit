import type { BookFileRef, EditionSyncBookState, ReadAloudProgressSync } from '@bookorbit/types'
import { bookFormatEntries, isPlainEpubEntry } from '@/features/book/lib/book-formats'

/**
 * `readAlong`: a read-along EPUB beside audio or another EPUB. `index`: edition sync covers the book.
 * `alignment`: saved timings link the book, and edition sync does not apply to this user or book.
 */
export type EditionSyncToggleKind = 'readAlong' | 'index' | 'alignment' | 'none'

interface ToggleKindInput {
  /** From `readAlongSyncCount`; null when no read-along syncs this book. */
  readAlongCount: number | null
  /** The user has edition sync, and it is on for them and the server. */
  editionSyncVisible: boolean
  state: EditionSyncBookState | null
  sync: ReadAloudProgressSync
}

export function editionSyncToggleKind({ readAlongCount, editionSyncVisible, state, sync }: ToggleKindInput): EditionSyncToggleKind {
  if (readAlongCount !== null) return 'readAlong'
  if (editionSyncVisible && state?.eligible) return 'index'
  return sync.source === 'alignment' ? 'alignment' : 'none'
}

/** What upstream's per-book read-aloud sync works with, read from the book's own files. */
export interface ReadAlongEditions {
  hasReadAlong: boolean
  hasAudio: boolean
  /** A second EPUB beside the read-along, which upstream keeps in step through the narration. */
  hasEpubCopy: boolean
}

export function readAlongEditions(
  files: readonly Pick<BookFileRef, 'id' | 'format' | 'role' | 'sizeBytes' | 'mediaOverlay'>[],
  formatPriority?: readonly string[] | null,
): ReadAlongEditions {
  const entries = bookFormatEntries(files, formatPriority)
  const readAlong = entries.find((entry) => entry.readAlong)
  return {
    hasReadAlong: readAlong !== undefined,
    hasAudio: entries.some((entry) => entry.audio),
    hasEpubCopy: readAlong !== undefined && (readAlong.files.length > 1 || entries.some(isPlainEpubEntry)),
  }
}

/** Editions upstream's read-aloud sync keeps together, or null when it has nothing to sync for this book. */
export function readAlongSyncCount(editions: ReadAlongEditions): number | null {
  if (!editions.hasReadAlong || !(editions.hasAudio || editions.hasEpubCopy)) return null
  return 1 + Number(editions.hasAudio) + Number(editions.hasEpubCopy)
}

/**
 * Whether positions sync, or will once the book is indexed. Saved timings sync without edition sync's say,
 * so a book that syncs now reads as on whatever the edition sync choice is.
 */
export function editionSyncToggleValue(
  kind: EditionSyncToggleKind,
  state: EditionSyncBookState | null,
  sync: ReadAloudProgressSync,
  syncKnown: boolean,
): boolean {
  if (kind === 'readAlong' || kind === 'alignment') return sync.mode === 'auto'
  if (kind === 'none') return false
  return (syncKnown && sync.state === 'enabled') || (state?.syncEnabled === true && sync.mode !== 'disabled')
}
