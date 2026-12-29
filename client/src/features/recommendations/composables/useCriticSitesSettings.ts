// Fork: the draft of the critic sites on Settings › Fork settings › Discovery.
import { ref, shallowRef } from 'vue'
import type { DiscoverCriticSettings } from '@bookorbit/types'
import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { fetchCriticSettings, saveCriticSite, type CriticSite } from '../api/critic-sites'

export function useCriticSitesSettings() {
  const saved = shallowRef<DiscoverCriticSettings | null>(null)
  const loadFailed = ref(false)
  const { draft, changes, unsaved, reset } = useSettingsDraft<Record<CriticSite, boolean>>(
    () => saved.value && { kirkus: saved.value.kirkus, bookmarks: saved.value.bookmarks },
  )

  async function load(): Promise<void> {
    loadFailed.value = false
    try {
      saved.value = await fetchCriticSettings()
    } catch {
      loadFailed.value = true
    }
  }

  /** One site after the other, as each answer holds both. Throws once all were tried. */
  async function save(): Promise<void> {
    let failure: unknown
    for (const [site, enabled] of Object.entries(changes.value) as [CriticSite, boolean][]) {
      try {
        saved.value = await saveCriticSite(site, enabled)
      } catch (error) {
        failure = error
      }
    }
    if (failure) throw failure
  }

  return { saved, draft, loadFailed, unsaved, discard: reset, load, save }
}
