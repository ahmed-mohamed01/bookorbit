// Fork: the draft of the ranking by taste on Settings › Fork settings › Discovery.
import { computed, ref, shallowRef, watch } from 'vue'
import type { DiscoverMatchModels, DiscoverTasteRanking } from '@bookorbit/types'
import { ApiError } from '@/lib/api-json'
import { fetchTasteRanking, fetchTasteRankingModels, saveTasteRanking } from '../api/tastes'

function failureText(error: unknown): string {
  if (error instanceof ApiError) return error.serverMessage || error.message
  return error instanceof Error && error.message ? error.message : ''
}

export function useTasteRankingSettings() {
  const saved = shallowRef<DiscoverTasteRanking | null>(null)
  const draft = ref<DiscoverTasteRanking | null>(null)
  const loadFailed = ref(false)
  const models = shallowRef<DiscoverMatchModels | null>(null)
  const modelsFailed = ref(false)
  const editing = ref(false)
  /** The provider's own words when it could not make the numbers, null before a failed save. */
  const testError = ref<string | null>(null)

  // A provider's refusal describes the choice that was tested, not the one being edited now.
  watch(draft, () => (testError.value = null), { deep: true })

  const model = computed(() => draft.value?.model?.trim() || null)
  const unsaved = computed(() => {
    const stored = saved.value
    const edited = draft.value
    if (!stored || !edited) return 0
    return [edited.enabled !== stored.enabled, edited.connectionId !== stored.connectionId, model.value !== stored.model].filter(Boolean).length
  })
  /** Untouched settings never block the save bar, which the rest of the page shares. */
  const invalid = computed(() => {
    if (!unsaved.value) return false
    const chosen = draft.value?.connectionId != null
    return chosen !== (model.value !== null) || (Boolean(draft.value?.enabled) && !chosen)
  })

  function keep(settings: DiscoverTasteRanking): void {
    saved.value = settings
    draft.value = { ...settings }
    testError.value = null
  }

  function discard(): void {
    editing.value = false
    testError.value = null
    if (saved.value) keep(saved.value)
  }

  async function loadModels(): Promise<void> {
    modelsFailed.value = false
    try {
      models.value = await fetchTasteRankingModels()
    } catch {
      modelsFailed.value = true
    }
  }

  async function load(): Promise<void> {
    loadFailed.value = false
    const ranking = fetchTasteRanking().then(
      (settings) => keep(settings),
      () => {
        loadFailed.value = true
      },
    )
    await Promise.all([ranking, loadModels()])
  }

  /** Answers false when the provider could not make the numbers; the edits stay. */
  async function save(): Promise<boolean> {
    if (!draft.value) return true
    if (invalid.value) return false
    testError.value = null
    try {
      keep(await saveTasteRanking({ ...draft.value, model: model.value }))
      editing.value = false
      return true
    } catch (error) {
      testError.value = failureText(error)
      editing.value = true
      return false
    }
  }

  return { saved, draft, loadFailed, models, modelsFailed, editing, testError, unsaved, invalid, discard, load, loadModels, save }
}
