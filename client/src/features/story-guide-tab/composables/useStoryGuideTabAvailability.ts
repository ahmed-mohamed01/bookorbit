import { computed, inject, watch, type InjectionKey, type Ref } from 'vue'
import { Permission, type BookDetail } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'
import { storyGuidePublishing } from '@/features/story-guide/lib/story-guide-presentation'

// Plus guides must not reach upstream's public Guide Hub, so the fork never offers Publish.
storyGuidePublishing.enabled = false

export const STORY_GUIDE_TAB_AVAILABLE: InjectionKey<Readonly<Ref<boolean>>> = Symbol('story-guide-tab-available')

/** Whether the server offers story guides; a book it cannot build one for still gets the tab, which explains why. */
export function useStoryGuideTabAvailability(book: () => BookDetail | null | undefined) {
  const { ensureAppInfo, supportsFeature, storyGuides } = useAppInfo()
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()
  watch(
    () => !!book(),
    (value) => {
      if (value) void ensureAppInfo()
    },
    { immediate: true },
  )
  return computed(() => {
    const info = storyGuides.value
    if (!book() || !supportsFeature('story-guides')) return false
    if (!info || info.building || info.served) return true
    return supportsFeature('story-guide-files') && hasPermission(Permission.LibraryGenerateStoryGuide) && !isDemoRestrictedAccount.value
  })
}

/** Upstream's story guide card on Details repeats the Story Guide tab's status, built note and actions, so it shows only without the tab. */
export function useStoryGuideCardOnDetails() {
  const tab = inject(STORY_GUIDE_TAB_AVAILABLE, null)
  return computed(() => !tab?.value)
}
