import { computed, inject, watch, type InjectionKey, type Ref } from 'vue'
import type { BookDetail } from '@bookorbit/types'
import { usePublicDemo } from '@/composables/usePublicDemo'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'

export const STORY_GUIDE_TAB_AVAILABLE: InjectionKey<Readonly<Ref<boolean>>> = Symbol('story-guide-tab-available')

/**
 * Whether the server offers story guides; a book it cannot build one for still gets the tab, which explains why.
 * A public demo refuses the tab's own endpoints, so its visitors keep upstream's card on Details.
 */
export function useStoryGuideTabAvailability(book: () => BookDetail | null | undefined) {
  const { ensureAppInfo, supportsFeature, storyGuides } = useAppInfo()
  const { publicDemo } = usePublicDemo()
  watch(
    () => !!book(),
    (value) => {
      if (value) void ensureAppInfo()
    },
    { immediate: true },
  )
  return computed(() => {
    const info = storyGuides.value
    if (publicDemo.value || !book() || !supportsFeature('story-guides')) return false
    return !info || info.building || info.served
  })
}

/** Upstream's story guide card on Details repeats the Story Guide tab's status, built note and actions, so it shows only without the tab. */
export function useStoryGuideCardOnDetails() {
  const tab = inject(STORY_GUIDE_TAB_AVAILABLE, null)
  return computed(() => !tab?.value)
}
