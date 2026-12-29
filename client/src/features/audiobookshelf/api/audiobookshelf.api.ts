import { api } from '@/lib/api'
import { readApiErrorDetail } from '@/lib/api-error'
import { jsonBody } from '@/lib/api-json'
import type {
  AudiobookshelfBookState,
  AudiobookshelfBookStateBucket,
  AudiobookshelfBookStatePage,
  AudiobookshelfBookSyncLink,
  AudiobookshelfBookSyncLive,
  AudiobookshelfCleanupPayload,
  AudiobookshelfCleanupResult,
  AudiobookshelfConnectionTestPayload,
  AudiobookshelfConnectionTestResult,
  AudiobookshelfExclusionPayload,
  AudiobookshelfLinkBookPayload,
  AudiobookshelfLibrariesResponse,
  AudiobookshelfMappingSuggestions,
  AudiobookshelfReconcileDirection,
  AudiobookshelfRescanResult,
  AudiobookshelfSettings,
  AudiobookshelfSyncResult,
  UpsertAudiobookshelfSettingsPayload,
  BookSearchOption,
} from '@bookorbit/types'

export type {
  AudiobookshelfBookState,
  AudiobookshelfBookStateBucket,
  AudiobookshelfBookStatePage,
  AudiobookshelfCleanupPayload,
  AudiobookshelfCleanupResult,
  AudiobookshelfSyncResult,
} from '@bookorbit/types'

const BASE = '/api/v1/audiobookshelf'
const BOOK_SEARCH_PATH = '/api/v1/books/search'

export type { BookSearchOption }

async function responseError(response: Response, fallback: string, conflictMessage?: string): Promise<Error> {
  if (response.status === 409 && conflictMessage) return new Error(conflictMessage)
  return new Error((await readApiErrorDetail(response)) ?? fallback)
}

export async function fetchAudiobookshelfSettings(): Promise<AudiobookshelfSettings> {
  const response = await api(`${BASE}/settings`)
  if (!response.ok) throw await responseError(response, 'Failed to load Audiobookshelf settings')
  return response.json()
}

export async function fetchAudiobookshelfLibraries(): Promise<AudiobookshelfLibrariesResponse> {
  const response = await api(`${BASE}/libraries`)
  if (!response.ok) throw await responseError(response, 'Failed to load Audiobookshelf libraries')
  return response.json()
}

export async function updateAudiobookshelfSettings(payload: UpsertAudiobookshelfSettingsPayload): Promise<AudiobookshelfSettings> {
  const response = await api(`${BASE}/settings`, jsonBody('PATCH', payload))
  if (!response.ok) throw await responseError(response, 'Failed to save Audiobookshelf settings')
  return response.json()
}

export async function suggestAudiobookshelfPathMappings(): Promise<AudiobookshelfMappingSuggestions> {
  const response = await api(`${BASE}/path-mappings/suggest`, { method: 'POST' })
  if (!response.ok) {
    throw await responseError(response, 'Failed to suggest folder mappings', 'An Audiobookshelf inventory walk is already running')
  }
  return response.json()
}

export async function disconnectAudiobookshelf(): Promise<void> {
  const response = await api(`${BASE}/settings`, { method: 'DELETE' })
  if (!response.ok) throw await responseError(response, 'Failed to disconnect Audiobookshelf')
}

export async function testAudiobookshelfConnection(payload: AudiobookshelfConnectionTestPayload): Promise<AudiobookshelfConnectionTestResult> {
  const response = await api(`${BASE}/test-connection`, jsonBody('POST', payload))
  if (!response.ok) throw await responseError(response, 'Failed to test Audiobookshelf connection')
  return response.json()
}

export async function fetchAudiobookshelfBookStates(
  bucket: AudiobookshelfBookStateBucket,
  page: number,
  pageSize: number,
  q?: string,
): Promise<AudiobookshelfBookStatePage> {
  const params = new URLSearchParams({ bucket, page: String(page), pageSize: String(pageSize) })
  if (q) params.set('q', q)
  const response = await api(`${BASE}/books?${params.toString()}`)
  if (!response.ok) throw await responseError(response, 'Failed to load Audiobookshelf books')
  return response.json()
}

export async function fetchAudiobookshelfSyncLink(bookId: number): Promise<AudiobookshelfBookSyncLink | null> {
  const response = await api(`${BASE}/books/for-book/${bookId}`)
  if (!response.ok) throw await responseError(response, 'Failed to load the Audiobookshelf link')
  // The route answers an empty body when the book has no link, so read text before parsing.
  const body = await response.text()
  return body ? (JSON.parse(body) as AudiobookshelfBookSyncLink) : null
}

export async function fetchAudiobookshelfSyncLive(absLibraryItemId: string): Promise<AudiobookshelfBookSyncLive> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/live`)
  if (!response.ok) throw await responseError(response, 'Failed to check Audiobookshelf')
  return response.json()
}

/** Carries the HTTP status so the caller can tell a busy sync from an unreachable Audiobookshelf. */
export class AudiobookshelfReconcileError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'AudiobookshelfReconcileError'
  }
}

export async function reconcileAudiobookshelfPosition(
  absLibraryItemId: string,
  direction: AudiobookshelfReconcileDirection,
): Promise<AudiobookshelfBookSyncLive> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/reconcile`, jsonBody('POST', { direction }))
  if (!response.ok) {
    const error = await responseError(response, 'Failed to sync the position')
    throw new AudiobookshelfReconcileError(error.message, response.status)
  }
  return response.json()
}

export function audiobookshelfCoverUrl(absLibraryItemId: string): string {
  return `${BASE}/books/${encodeURIComponent(absLibraryItemId)}/cover`
}

export async function confirmAudiobookshelfMatch(absLibraryItemId: string): Promise<AudiobookshelfBookState> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/confirm`, { method: 'POST' })
  if (!response.ok) throw await responseError(response, 'Failed to confirm Audiobookshelf match')
  return response.json()
}

export async function linkAudiobookshelfBook(
  absLibraryItemId: string,
  bookId: AudiobookshelfLinkBookPayload['bookId'],
): Promise<AudiobookshelfBookState> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/link`, jsonBody('PATCH', { bookId }))
  if (!response.ok) throw await responseError(response, 'Failed to link Audiobookshelf book')
  return response.json()
}

export async function unlinkAudiobookshelfBook(absLibraryItemId: string): Promise<AudiobookshelfBookState> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/link`, { method: 'DELETE' })
  if (!response.ok) throw await responseError(response, 'Failed to unlink Audiobookshelf book')
  return response.json()
}

export async function updateAudiobookshelfBookExclusion(
  absLibraryItemId: string,
  syncExcluded: AudiobookshelfExclusionPayload['syncExcluded'],
): Promise<AudiobookshelfBookState> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/exclusion`, jsonBody('PATCH', { syncExcluded }))
  if (!response.ok) throw await responseError(response, 'Failed to update Audiobookshelf book')
  return response.json()
}

/** Syncs one matched book now, whether or not it syncs on its own. */
export async function syncAudiobookshelfBook(absLibraryItemId: string): Promise<AudiobookshelfBookState> {
  const response = await api(`${BASE}/books/${encodeURIComponent(absLibraryItemId)}/sync`, { method: 'POST' })
  if (!response.ok) throw await responseError(response, 'Failed to sync this book', 'An Audiobookshelf sync is already running')
  return response.json()
}

export async function rescanAudiobookshelfMatches(): Promise<AudiobookshelfRescanResult> {
  const response = await api(`${BASE}/books/rescan`, { method: 'POST' })
  if (!response.ok) {
    throw await responseError(response, 'Failed to rescan Audiobookshelf matches', 'An Audiobookshelf inventory walk is already running')
  }
  return response.json()
}

export async function cleanupAudiobookshelfStaleEntries(payload: AudiobookshelfCleanupPayload = {}): Promise<AudiobookshelfCleanupResult> {
  const response = await api(`${BASE}/books/cleanup-stale`, jsonBody('POST', payload))
  if (!response.ok) {
    throw await responseError(response, 'Failed to clean up stale Audiobookshelf entries', 'An Audiobookshelf cleanup is already running')
  }
  return response.json()
}

export async function searchAudiobookshelfLinkCandidates(query: string, limit = 10): Promise<BookSearchOption[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) })
  const response = await api(`${BOOK_SEARCH_PATH}?${params.toString()}`)
  if (!response.ok) throw await responseError(response, 'Failed to search books')
  return response.json()
}

export async function startAudiobookshelfSync(): Promise<AudiobookshelfSyncResult> {
  const response = await api(`${BASE}/sync`, { method: 'POST' })
  if (!response.ok) {
    throw await responseError(response, 'Failed to sync Audiobookshelf', 'An Audiobookshelf sync is already running')
  }
  return response.json()
}

/** Every matched book this once, for an account that otherwise syncs only chosen books. */
export async function startAudiobookshelfSyncAll(): Promise<AudiobookshelfSyncResult> {
  const response = await api(`${BASE}/sync-all`, { method: 'POST' })
  if (!response.ok) {
    throw await responseError(response, 'Failed to sync Audiobookshelf', 'An Audiobookshelf sync is already running')
  }
  return response.json()
}

export async function startAudiobookshelfFullResync(): Promise<AudiobookshelfSyncResult> {
  const response = await api(`${BASE}/full-resync`, { method: 'POST' })
  if (!response.ok) {
    throw await responseError(response, 'Failed to fully resync Audiobookshelf', 'An Audiobookshelf sync is already running')
  }
  return response.json()
}
