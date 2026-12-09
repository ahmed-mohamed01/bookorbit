// Fork: Absorb settings sync. Admin state for Settings › Fork.
import { ref } from 'vue'
import type { AbsorbSettingsSyncAdminState } from '@bookorbit/types'

import * as syncApi from '../api/absorb-settings-sync'

export function useAbsorbSettingsSync() {
  const state = ref<AbsorbSettingsSyncAdminState | null>(null)
  const loading = ref(false)
  const acting = ref(false)
  const loadFailed = ref(false)

  async function load(): Promise<void> {
    loading.value = state.value === null
    try {
      state.value = await syncApi.fetchAbsorbSettingsSync()
      loadFailed.value = false
    } catch {
      // Stale state stays on screen; the section says the refresh failed.
      loadFailed.value = true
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
      state.value = await syncApi.updateAbsorbSettingsSync({ enabled })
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

  return { state, loading, loadFailed, acting, load, setEnabled, purgeUser, purgeAll }
}
