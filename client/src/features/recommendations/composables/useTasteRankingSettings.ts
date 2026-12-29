// Fork: the draft of the ranking by taste on Settings › Fork settings › Discovery.
import { computed, ref, shallowRef } from 'vue'
import type { DiscoverTasteRanking } from '@bookorbit/types'
import { fetchTasteRanking, saveTasteRanking } from '../api/tastes'

export function useTasteRankingSettings() {
  const saved = shallowRef<DiscoverTasteRanking | null>(null)
  const draft = ref<DiscoverTasteRanking | null>(null)
  const loadFailed = ref(false)

  const model = computed(() => draft.value?.model?.trim() || null)
  const unsaved = computed(() => {
    const stored = saved.value
    const edited = draft.value
    if (!stored || !edited) return 0
    return [edited.enabled !== stored.enabled, edited.connectionId !== stored.connectionId, model.value !== stored.model].filter(Boolean).length
  })
  /** Untouched settings never block the save bar, which the critic sites share. */
  const invalid = computed(() => {
    if (!unsaved.value) return false
    const chosen = draft.value?.connectionId != null
    return chosen !== (model.value !== null) || (Boolean(draft.value?.enabled) && !chosen)
  })

  function keep(settings: DiscoverTasteRanking): void {
    saved.value = settings
    draft.value = { ...settings }
  }

  function discard(): void {
    if (saved.value) keep(saved.value)
  }

  async function load(): Promise<void> {
    loadFailed.value = false
    try {
      keep(await fetchTasteRanking())
    } catch {
      loadFailed.value = true
    }
  }

  async function save(): Promise<void> {
    if (draft.value) keep(await saveTasteRanking({ ...draft.value, model: model.value }))
  }

  return { draft, loadFailed, unsaved, invalid, discard, load, save }
}
