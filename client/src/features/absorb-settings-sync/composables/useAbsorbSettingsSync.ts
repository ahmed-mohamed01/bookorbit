// Fork: Lectern settings sync. State for the admin section of Settings › Fork settings.
import { ref } from 'vue'
import type { AbsorbSettingsSyncAdminState } from '@bookorbit/types'

import * as syncApi from '../api/absorb-settings-sync'
import { useMyCopies } from './useMyCopies'

export function useAbsorbSettingsSync() {
  const state = ref<AbsorbSettingsSyncAdminState | null>(null)
  const mine = useMyCopies()
  const loading = ref(false)
  const acting = ref(false)
  const loadFailed = ref(false)
  /** Counts reads and switch changes, so a read that a later one overtook is dropped. */
  let request = 0

  async function load(): Promise<void> {
    const current = ++request
    loading.value = state.value === null
    try {
      const [loaded] = await Promise.all([syncApi.fetchAbsorbSettingsSync(), mine.load()])
      if (current !== request) return
      state.value = loaded
      loadFailed.value = false
    } catch {
      // Stale state stays on screen; the section says the refresh failed.
      if (current === request) loadFailed.value = true
    } finally {
      loading.value = false
    }
  }

  async function act(call: () => Promise<unknown>): Promise<boolean> {
    acting.value = true
    try {
      await call()
      await load()
      return true
    } catch {
      return false
    } finally {
      acting.value = false
    }
  }

  async function setEnabled(enabled: boolean): Promise<boolean> {
    acting.value = true
    try {
      const updated = await syncApi.updateAbsorbSettingsSync({ enabled })
      request++
      await mine.load()
      state.value = updated
      return true
    } catch {
      return false
    } finally {
      acting.value = false
    }
  }

  function purgeUser(userId: number): Promise<boolean> {
    return act(() => syncApi.purgeAbsorbSettingsUser(userId))
  }

  function purgeAll(): Promise<boolean> {
    return act(() => syncApi.purgeAbsorbSettingsAll())
  }

  return { state, mine, loading, loadFailed, acting, load, setEnabled, purgeUser, purgeAll }
}
