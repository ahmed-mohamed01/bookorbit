// Fork: what the Discover AI feature is set to on Settings › Fork settings › Discovery.
import { onMounted, ref } from 'vue'
import { getSettings } from '@/features/ai/api/ai.api'

export function useDiscoverAiFeature() {
  const state = ref<'on' | 'off' | 'noModel' | null>(null)
  const failed = ref(false)

  async function load(): Promise<void> {
    failed.value = false
    try {
      const settings = await getSettings()
      const enabled = settings.features.find(({ id }) => id === 'discover-opinions')?.settings.enabled ?? false
      const fast = settings.slots?.fast
      // The switch alone writes nothing: the feature's work goes to the Fast model.
      state.value = !enabled ? 'off' : fast?.connectionId != null && fast.model ? 'on' : 'noModel'
    } catch {
      failed.value = true
    }
  }

  onMounted(load)

  return { state, failed, load }
}
