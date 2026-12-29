import { computed, ref } from 'vue'
import {
  startAudiobookshelfFullResync,
  startAudiobookshelfSync,
  startAudiobookshelfSyncAll,
  type AudiobookshelfSyncResult,
} from '../api/audiobookshelf.api'
import { currentAudiobookshelfRequest, onAudiobookshelfReset } from '../api/cached-settings'
import { useAudiobookshelfLinkedBooks } from './useAudiobookshelfLinkedBooks'
import { useAudiobookshelfSettings } from './useAudiobookshelfSettings'

type SyncMode = 'incremental' | 'all' | 'full'

const START: Record<SyncMode, () => Promise<AudiobookshelfSyncResult>> = {
  incremental: () => startAudiobookshelfSync(),
  all: () => startAudiobookshelfSyncAll(),
  full: () => startAudiobookshelfFullResync(),
}

const syncing = ref(false)
const syncMode = ref<SyncMode | null>(null)
const lastResult = ref<AudiobookshelfSyncResult | null>(null)
const error = ref<string | null>(null)

const isFullResync = computed(() => syncing.value && syncMode.value === 'full')

onAudiobookshelfReset(() => {
  syncing.value = false
  syncMode.value = null
  lastResult.value = null
  error.value = null
})

export function useAudiobookshelfSync() {
  async function run(mode: SyncMode): Promise<boolean> {
    if (syncing.value) return false
    const isCurrent = currentAudiobookshelfRequest()
    syncing.value = true
    syncMode.value = mode
    error.value = null
    lastResult.value = null
    try {
      const result = await START[mode]()
      if (!isCurrent()) return false
      lastResult.value = result
      await useAudiobookshelfSettings().fetchSettings({ force: true })
      if (!isCurrent()) return false
      await useAudiobookshelfLinkedBooks()
        .loadAllBuckets()
        .catch(() => undefined)
      return isCurrent()
    } catch (err) {
      if (!isCurrent()) return false
      error.value = err instanceof Error ? err.message : 'Failed to sync Audiobookshelf'
      await useAudiobookshelfSettings().fetchSettings({ force: true })
      return false
    } finally {
      if (isCurrent()) {
        syncing.value = false
        syncMode.value = null
      }
    }
  }

  async function syncNow(): Promise<boolean> {
    return run('incremental')
  }

  async function syncAll(): Promise<boolean> {
    return run('all')
  }

  async function fullResync(): Promise<boolean> {
    return run('full')
  }

  return { syncing, syncMode, lastResult, error, isFullResync, syncNow, syncAll, fullResync }
}
