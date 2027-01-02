import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { Permission, type EditionSyncBookState } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { followJobType } from '@/features/jobs/lib/follow-job-type'
import { i18n } from '@/i18n'
import {
  fetchEditionSyncBookState,
  reindexEditionSyncBook,
  retryEditionSyncBook,
  runEditionSyncBookNow,
  updateEditionSyncBookState,
} from '../api/edition-sync.api'
import { useEditionSyncSettings } from './useEditionSyncSettings'

export const EDITION_SYNC_VIEW_REFRESH_MS = 30_000

function messageOf(err: unknown, fallbackKey: string): string {
  return err instanceof Error && err.message ? err.message : i18n.global.t(fallbackKey)
}

export function useEditionSyncBookState(bookId: Ref<number>, filesKey?: () => string) {
  const { hasPermission } = usePermissions()
  const { settings, fetchSettings } = useEditionSyncSettings()

  const state = ref<EditionSyncBookState | null>(null)
  const settingsLoaded = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const acting = ref(false)
  const error = ref<string | null>(null)
  let settingsRequestId = 0
  let stateRequestId = 0
  let loadRequestId = 0
  let stopFollowing: (() => void) | null = null
  let lastFetchAt = 0
  let disposed = false

  const allowed = computed(() => hasPermission(Permission.EditionSync))
  const visible = computed(() => allowed.value && settingsLoaded.value && settings.value?.effectiveEnabled === true)
  const syncEnabled = computed(() => state.value?.syncEnabled === true)
  const editionCount = computed(() => state.value?.editionCount ?? 2)
  const eligible = computed(() => state.value?.eligible !== false)
  const busy = computed(() => loading.value || saving.value || acting.value)
  const polling = computed(() => syncEnabled.value && ['running', 'queued', 'stale'].includes(state.value?.index.status ?? ''))

  function unfollow(): void {
    stopFollowing?.()
    stopFollowing = null
  }

  function running(): boolean {
    return state.value?.index.status === 'running'
  }

  async function refresh(): Promise<void> {
    const targetBookId = bookId.value
    const requestId = ++stateRequestId
    lastFetchAt = Date.now()
    try {
      const next = await fetchEditionSyncBookState(targetBookId)
      if (!disposed && requestId === stateRequestId && bookId.value === targetBookId) state.value = next
    } catch {
      // A failed refresh keeps the last known state; the next push or poll retries.
    }
  }

  /** While the index is moving, the Jobs push for edition sync keeps the state current. */
  function followWhileActive(): void {
    if (disposed || !polling.value) return unfollow()
    stopFollowing ??= followJobType('edition-sync', refresh, running)
  }

  watch(bookId, unfollow, { flush: 'sync' })
  watch(state, followWhileActive)
  if (filesKey) {
    watch(filesKey, () => {
      if (visible.value) void refresh()
    })
  }
  // A ready index can turn stale or failed server-side; coming back to the page picks that up.
  function refreshOnView(): void {
    if (document.visibilityState !== 'visible' || !visible.value || !state.value) return
    if (Date.now() - lastFetchAt < EDITION_SYNC_VIEW_REFRESH_MS) return
    void refresh()
  }
  document.addEventListener('visibilitychange', refreshOnView)
  onScopeDispose(() => {
    disposed = true
    unfollow()
    document.removeEventListener('visibilitychange', refreshOnView)
  })

  watch(
    allowed,
    async (isAllowed) => {
      const requestId = ++settingsRequestId
      settingsLoaded.value = false
      if (!isAllowed) return
      await fetchSettings()
      if (requestId === settingsRequestId) settingsLoaded.value = true
    },
    { immediate: true },
  )

  watch(
    [bookId, visible],
    async ([currentBookId, isVisible]) => {
      const requestId = ++stateRequestId
      const loadId = ++loadRequestId
      state.value = null
      error.value = null
      if (!isVisible) {
        loading.value = false
        return
      }
      loading.value = true
      lastFetchAt = Date.now()
      try {
        const next = await fetchEditionSyncBookState(currentBookId)
        if (requestId === stateRequestId) state.value = next
      } catch {
        if (requestId === stateRequestId) error.value = i18n.global.t('editionSync.errors.loadFailed')
      } finally {
        if (loadId === loadRequestId) loading.value = false
      }
    },
    { immediate: true },
  )

  async function act(call: (id: number) => Promise<EditionSyncBookState>, failureKey: string): Promise<void> {
    if (!visible.value || acting.value) return
    const targetBookId = bookId.value
    const requestId = ++stateRequestId
    acting.value = true
    error.value = null
    try {
      const next = await call(targetBookId)
      if (requestId === stateRequestId && bookId.value === targetBookId) state.value = next
    } catch (err) {
      if (bookId.value === targetBookId) error.value = messageOf(err, failureKey)
    } finally {
      acting.value = false
    }
  }

  async function setSyncEnabled(value: boolean): Promise<boolean> {
    if (!visible.value || saving.value) return false
    const targetBookId = bookId.value
    const previous = state.value
    const requestId = ++stateRequestId
    saving.value = true
    error.value = null
    try {
      const next = await updateEditionSyncBookState(targetBookId, { syncEnabled: value })
      if (requestId === stateRequestId && bookId.value === targetBookId) state.value = next
      return true
    } catch (err) {
      if (bookId.value === targetBookId) {
        if (requestId === stateRequestId) state.value = previous
        error.value = messageOf(err, 'editionSync.errors.saveFailed')
      }
      return false
    } finally {
      saving.value = false
    }
  }

  function runNow(): Promise<void> {
    return act(runEditionSyncBookNow, 'editionSync.errors.runFailed')
  }

  function retry(): Promise<void> {
    return act(retryEditionSyncBook, 'editionSync.errors.retryFailed')
  }

  function reindex(): Promise<void> {
    return act(reindexEditionSyncBook, 'editionSync.errors.reindexFailed')
  }

  return { state, visible, syncEnabled, editionCount, eligible, busy, saving, acting, error, setSyncEnabled, runNow, retry, reindex, refresh }
}
