import { useDebounceFn } from '@vueuse/core'
import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type {
  AudiobookshelfBookState,
  AudiobookshelfBookSyncLink,
  AudiobookshelfBookSyncLive,
  AudiobookshelfReconcileDirection,
} from '@bookorbit/types'
import {
  confirmAudiobookshelfMatch,
  fetchAudiobookshelfBookStates,
  linkAudiobookshelfBook,
  reconcileAudiobookshelfPosition,
  syncAudiobookshelfBook,
  unlinkAudiobookshelfBook,
  updateAudiobookshelfBookExclusion,
} from '@/features/audiobookshelf/api/audiobookshelf.api'
import { currentAudiobookshelfRequest } from '@/features/audiobookshelf/api/cached-settings'
import { reconcileFailureKey } from '@/features/book/lib/abs-sync-status'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_PAGE_SIZE = 10
const TOAST = 'book.detail.editionLink.abs.row.toast.'
const SYNC_ERROR = 'settings.integrations.audiobookshelf.books.lastError'

export type AbsSyncBusy = AudiobookshelfReconcileDirection | 'retry' | 'sync' | 'resume' | 'pause' | 'confirm' | 'change'

/** The slice of useAudiobookshelfSyncLink the actions drive. */
export interface AudiobookshelfSyncHandle {
  link: Ref<AudiobookshelfBookSyncLink | null>
  live: Ref<AudiobookshelfBookSyncLive | null>
  refreshLive: () => Promise<void>
  applyLive: (status: AudiobookshelfBookSyncLive) => void
  reload: () => Promise<void>
}

/**
 * Everything the Audiobookshelf row changes on the Audiobookshelf side: reconciling a position, pausing or resuming
 * the match's sync, confirming a match under review, and swapping the matched item for another.
 */
export function useAudiobookshelfSyncActions(sync: AudiobookshelfSyncHandle, audioBookId: () => number | null) {
  const { t } = useI18n()

  const busy = ref<AbsSyncBusy | null>(null)
  const actionError = ref<string | null>(null)

  function clearError(): void {
    actionError.value = null
  }

  async function reconcile(direction: AudiobookshelfReconcileDirection): Promise<boolean> {
    const link = sync.link.value
    if (!link || busy.value) return false
    busy.value = direction
    actionError.value = null
    try {
      const live = await reconcileAudiobookshelfPosition(link.absLibraryItemId, direction)
      if (sync.link.value?.absLibraryItemId === link.absLibraryItemId) sync.applyLive(live)
      return true
    } catch (error) {
      actionError.value = t(reconcileFailureKey(error))
      return false
    } finally {
      busy.value = null
    }
  }

  // Busy until the refresh settles, so the old status never reads as actionable again in between.
  async function retry(): Promise<void> {
    if (!sync.link.value || busy.value) return
    busy.value = 'retry'
    actionError.value = null
    try {
      await sync.refreshLive()
    } finally {
      busy.value = null
    }
  }

  async function runMatchChange(
    kind: AbsSyncBusy,
    change: (absLibraryItemId: string) => Promise<AudiobookshelfBookState>,
    successKey: () => string | null,
    turnOn = false,
  ): Promise<boolean> {
    const link = sync.link.value
    if (!link || busy.value) return false
    busy.value = kind
    const isCurrent = currentAudiobookshelfRequest()
    actionError.value = null
    try {
      let updated = await change(link.absLibraryItemId)
      if (!isCurrent()) return false
      let attemptedSync = kind === 'sync' || kind === 'resume'
      try {
        if (turnOn && !updated.syncOn) {
          attemptedSync = true
          updated = await updateAudiobookshelfBookExclusion(link.absLibraryItemId, false)
        }
      } finally {
        if (isCurrent()) await sync.reload()
      }
      if (!isCurrent()) return false
      if (attemptedSync && updated.syncError) {
        toast.error(t(SYNC_ERROR, { error: updated.syncError }))
        return false
      }
      const key = successKey()
      if (key) toast.success(t(TOAST + key))
      return true
    } catch (error) {
      if (isCurrent()) toast.error(turnOn && error instanceof Error ? error.message : t(`${TOAST}failed`))
      return false
    } finally {
      busy.value = null
    }
  }

  function resume(): Promise<boolean> {
    return runMatchChange(
      'resume',
      (id) => updateAudiobookshelfBookExclusion(id, false),
      () => 'resumed',
    )
  }

  /** Once, now, without changing whether the book syncs on its own. */
  function syncNow(): Promise<boolean> {
    return runMatchChange('sync', syncAudiobookshelfBook, () => 'synced')
  }

  /** Switching sync off only excludes the item; the match itself stays. */
  function pause(): Promise<boolean> {
    return runMatchChange(
      'pause',
      (id) => updateAudiobookshelfBookExclusion(id, true),
      () => 'paused',
    )
  }

  function confirm(): Promise<boolean> {
    return runMatchChange('confirm', confirmAudiobookshelfMatch, () => (sync.link.value?.syncing ? 'resumed' : null))
  }

  function confirmAndResume(): Promise<boolean> {
    return runMatchChange('confirm', confirmAudiobookshelfMatch, () => (sync.link.value?.syncing ? 'resumed' : null), true)
  }

  const query = ref('')
  const results = ref<AudiobookshelfBookState[]>([])
  const searching = ref(false)
  const searchError = ref(false)
  const hasSearched = ref(false)
  let searchRequestId = 0

  async function runSearch(value: string, requestId: number): Promise<void> {
    try {
      const page = await fetchAudiobookshelfBookStates('unmatched', 0, SEARCH_PAGE_SIZE, value.trim() || undefined)
      if (requestId !== searchRequestId) return
      results.value = page.items
      searchError.value = false
    } catch {
      if (requestId !== searchRequestId) return
      results.value = []
      searchError.value = true
    } finally {
      if (requestId === searchRequestId) {
        searching.value = false
        hasSearched.value = true
      }
    }
  }

  const search = useDebounceFn((value: string, requestId: number) => {
    if (requestId === searchRequestId) void runSearch(value, requestId)
  }, SEARCH_DEBOUNCE_MS)

  function setQuery(value: string): void {
    query.value = value
    const requestId = ++searchRequestId
    searching.value = true
    void search(value, requestId)
  }

  function resetSearch(): void {
    searchRequestId += 1
    query.value = ''
    results.value = []
    searching.value = false
    searchError.value = false
    hasSearched.value = false
  }

  // The previous item is unmatched before the new one is linked. If linking then fails, the previous one is
  // linked again on a best-effort basis, so a failure normally leaves the book where it started.
  async function change(item: AudiobookshelfBookState, turnOn = false): Promise<boolean> {
    const bookId = audioBookId()
    const previous = sync.link.value
    if (bookId === null || busy.value) return false
    const isCurrent = currentAudiobookshelfRequest()
    busy.value = 'change'
    actionError.value = null
    const keepOn = turnOn || previous?.syncing === true
    const keepOff = previous?.pausedReason === 'excluded' || previous?.pausedReason === 'not_selected'
    let unlinked = false
    let linked = false
    let failure: string | null = null
    try {
      if (previous && previous.absLibraryItemId !== item.absLibraryItemId) {
        await unlinkAudiobookshelfBook(previous.absLibraryItemId)
        unlinked = true
        if (!isCurrent()) return false
      }
      const updated = await linkAudiobookshelfBook(item.absLibraryItemId, bookId)
      if (!isCurrent()) return false
      linked = true
      if (keepOn ? !updated.syncOn : keepOff && updated.syncOn) {
        const switched = await updateAudiobookshelfBookExclusion(item.absLibraryItemId, !keepOn)
        if (!isCurrent()) return false
        if (keepOn && switched.syncError) failure = t(SYNC_ERROR, { error: switched.syncError })
      }
    } catch (error) {
      if (!isCurrent()) return false
      failure = linked && error instanceof Error ? error.message : t(`${TOAST}failed`)
      if (!linked && unlinked && previous) await linkAudiobookshelfBook(previous.absLibraryItemId, bookId).catch(() => undefined)
    } finally {
      if (isCurrent()) {
        // A failed reload should leave the result of the match change intact.
        await sync.reload().catch(() => undefined)
      }
      busy.value = null
    }
    if (!isCurrent()) return false
    if (linked) resetSearch()
    if (failure) toast.error(failure)
    else toast.success(t(TOAST + (turnOn && sync.link.value?.syncing ? 'resumed' : 'changed')))
    return linked
  }

  return {
    busy,
    actionError,
    clearError,
    reconcile,
    retry,
    syncNow,
    resume,
    pause,
    confirm,
    confirmAndResume,
    change,
    search: { query, results, searching, searchError, hasSearched, setQuery, reset: resetSearch },
  }
}
