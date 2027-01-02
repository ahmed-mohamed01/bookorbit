import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { BookDetail, BookDetailReadAloudSyncDeferral, ReadAloudProgressSync } from '@bookorbit/types'
import { api } from '@/lib/api'
import type { useReadAloudSyncStatus } from '@/features/book/composables/useReadAloudSyncStatus'
import { editionSyncToggleKind, editionSyncToggleValue, readAlongEditions, readAlongSyncCount, type EditionSyncToggleKind } from '../lib/toggle-plan'
import { lacksTimings } from '../lib/header-status'
import type { useEditionSyncBookState } from './useEditionSyncBookState'

interface Options {
  book: () => BookDetail & BookDetailReadAloudSyncDeferral
  editionSync: ReturnType<typeof useEditionSyncBookState>
  status: Pick<ReturnType<typeof useReadAloudSyncStatus>, 'sync' | 'loadState'>
  onSaved: (book: BookDetail) => void
}

/** An ebook and an audiobook linked by saved timings. */
const ALIGNED_EDITIONS = 2
/** The server tries again in the background, at most hourly for one book, so this need not be quick. */
export const TIMINGS_POLL_MS = 30_000

export function useEditionSyncToggle({ book, editionSync, status, onSaved }: Options) {
  const { t } = useI18n()
  /** The value being saved, shown until the server's answer is in. */
  const saving = ref<boolean | null>(null)

  const readAlongCount = computed(() => readAlongSyncCount(readAlongEditions(book().files, book().formatPriority)))
  const kind = computed<EditionSyncToggleKind>(() =>
    editionSyncToggleKind({
      readAlongCount: readAlongCount.value,
      editionSyncVisible: editionSync.visible.value,
      state: editionSync.state.value,
      sync: status.sync.value,
    }),
  )
  const count = computed(() => {
    if (kind.value === 'readAlong') return readAlongCount.value
    if (kind.value === 'index') return editionSync.editionCount.value
    return kind.value === 'alignment' ? ALIGNED_EDITIONS : null
  })
  const checked = computed(
    () => saving.value ?? editionSyncToggleValue(kind.value, editionSync.state.value, status.sync.value, status.loadState.value === null),
  )
  const disabled = computed(() => saving.value !== null || (kind.value === 'index' && editionSync.busy.value))

  async function saveReadAloudMode(value: boolean): Promise<void> {
    try {
      const res = await api(`/api/v1/books/${book().id}/read-aloud-sync`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: value ? 'auto' : 'disabled' }),
      })
      if (!res.ok) throw new Error('Failed to update read-aloud sync')
      onSaved((await res.json()) as BookDetail)
    } catch {
      toast.error(t('book.detail.details.readAloudSync.saveFailed'))
    }
  }

  /** Edition sync changes what syncs without changing the book record, so the book's read-aloud sync is asked for again. */
  async function refreshReadAloudSync(): Promise<boolean> {
    const bookId = book().id
    try {
      const res = await api(`/api/v1/books/${bookId}/read-aloud-sync`)
      if (!res.ok) return false
      const readAloudSync = (await res.json()) as ReadAloudProgressSync
      if (book().id === bookId) saveReadAloudSync(readAloudSync)
      return true
    } catch {
      return false
    }
  }

  function saveReadAloudSync(readAloudSync: ReadAloudProgressSync, deferred?: true): void {
    const updated: BookDetail & BookDetailReadAloudSyncDeferral = { ...book(), readAloudSync, readAloudSyncDeferred: deferred }
    onSaved(updated)
  }

  async function saveEditionSync(value: boolean): Promise<void> {
    const bookId = book().id
    if (!(await editionSync.setSyncEnabled(value)) || (await refreshReadAloudSync()) || book().id !== bookId) return
    // The choice is saved but its effect is unknown, so the book page's own check settles it.
    const mode = value ? 'auto' : 'disabled'
    saveReadAloudSync({ ...status.sync.value, mode, state: value ? 'unavailable' : 'disabled', unavailableReason: null }, true)
  }

  // As long as the card says sync is being set up. Saved timings can go missing, and the server saves those again.
  const awaitingTimings = computed(() => {
    const index = editionSync.state.value?.index
    if (kind.value !== 'index' || !checked.value || index?.status !== 'ready') return false
    return (index.alignment === 'pending' || index.alignment === 'saved') && lacksTimings(status.sync.value)
  })

  // Saving the timings is no job, so nothing is pushed when it ends. The refreshed state re-reads the sync below.
  watch(
    awaitingTimings,
    (waiting, _previous, onCleanup) => {
      if (!waiting) return
      const timer = setInterval(() => {
        if (document.visibilityState === 'visible' && !editionSync.busy.value) void editionSync.refresh()
      }, TIMINGS_POLL_MS)
      onCleanup(() => clearInterval(timer))
    },
    { immediate: true },
  )

  // A finished, outdated or still unlinked index changes whether the book syncs.
  watch(editionSync.state, (next, previous) => {
    if (saving.value !== null || kind.value !== 'index' || !next || !previous || next.bookId !== previous.bookId) return
    const sync = status.sync.value
    const unlinked = next.index.status === 'ready' && sync.source !== 'alignment' && sync.state !== 'enabled'
    if (unlinked || next.index.status !== previous.index.status) void refreshReadAloudSync()
  })

  async function toggle(value: boolean): Promise<void> {
    if (disabled.value || kind.value === 'none') return
    const target = kind.value
    saving.value = value
    try {
      // One edition sync call sets this user's choice and the book's read-aloud mode together.
      if (target === 'index') await saveEditionSync(value)
      else await saveReadAloudMode(value)
    } finally {
      saving.value = null
    }
  }

  return { kind, count, checked, disabled, toggle }
}
