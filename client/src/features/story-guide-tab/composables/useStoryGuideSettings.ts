import type { ForkStoryGuideSettings } from '@bookorbit/types'
import { ref } from 'vue'
import { fetchStoryGuideSettings, updateStoryGuideSettings } from '../api/story-guide-settings.api'

export function useStoryGuideSettings() {
  const settings = ref<ForkStoryGuideSettings | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<'load' | 'save' | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      settings.value = await fetchStoryGuideSettings()
    } catch {
      error.value = 'load'
    } finally {
      loading.value = false
    }
  }

  async function save(next: ForkStoryGuideSettings): Promise<void> {
    if (saving.value) return
    saving.value = true
    error.value = null
    try {
      settings.value = await updateStoryGuideSettings(next)
    } catch {
      error.value = 'save'
    } finally {
      saving.value = false
    }
  }

  return { settings, loading, saving, error, load, save }
}
