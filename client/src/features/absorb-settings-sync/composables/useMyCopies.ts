// Fork: the signed-in user's own stored Lectern settings copies.
import { ref, shallowRef } from 'vue'

import { fetchMyCopies, SettingsSyncDisabledError, type StoredCopy } from '../api/my-copies'

export function useMyCopies() {
  const copies = shallowRef<StoredCopy[]>([])
  const status = ref<'loading' | 'ready' | 'disabled' | 'failed'>('loading')
  const busy = ref(false)

  /** Never throws. The last result stays on screen until the new one arrives. */
  async function load(): Promise<void> {
    busy.value = true
    try {
      copies.value = await fetchMyCopies()
      status.value = 'ready'
    } catch (error) {
      status.value = error instanceof SettingsSyncDisabledError ? 'disabled' : 'failed'
    } finally {
      busy.value = false
    }
  }

  return { copies, status, busy, load }
}
