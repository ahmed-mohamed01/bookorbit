import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { BookDetail, StoryGuideStatus } from '@bookorbit/types'
import { storyGuideMenu, storyGuidePresentation } from '@/features/story-guide/lib/story-guide-presentation'
import { STORY_GUIDE_TAB_AVAILABLE, useStoryGuideCardOnDetails, useStoryGuideTabAvailability } from './useStoryGuideTabAvailability'

const app = vi.hoisted(() => ({ feature: true, files: false }))
const isDemoRestrictedAccount = ref(false)
const storyGuides = ref<{ building: boolean; served: boolean } | null>(null)
const hasPermission = vi.fn<(name: string) => boolean>(() => false)

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission, isDemoRestrictedAccount }) }))
vi.mock('@/features/settings/composables/useAppInfo', () => ({
  useAppInfo: () => ({
    ensureAppInfo: vi.fn<() => Promise<void>>(),
    supportsFeature: (feature: string) => (feature === 'story-guide-files' ? app.files : app.feature),
    storyGuides,
  }),
}))

function book(format: string, role = 'primary') {
  return { files: [{ format, role }] } as BookDetail
}

describe('useStoryGuideTabAvailability', () => {
  it('shows the tab to readers without the build permission', () => {
    expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(true)
    expect(hasPermission).not.toHaveBeenCalled()
  })

  it('shows the tab for books a guide cannot be built from, which explain why', () => {
    expect(useStoryGuideTabAvailability(() => book('m4b')).value).toBe(true)
    expect(useStoryGuideTabAvailability(() => book('cbz')).value).toBe(true)
    expect(useStoryGuideTabAvailability(() => book('pdf')).value).toBe(true)
    expect(useStoryGuideTabAvailability(() => book('epub', 'supplement')).value).toBe(true)
  })

  it('hides the tab until the book is loaded', () => {
    expect(useStoryGuideTabAvailability(() => null).value).toBe(false)
  })

  it('needs the server to offer story guides', () => {
    app.feature = false
    expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(false)
    expect(useStoryGuideTabAvailability(() => book('m4b')).value).toBe(false)
    expect(useStoryGuideTabAvailability(() => book('cbz')).value).toBe(false)
    expect(useStoryGuideTabAvailability(() => book('pdf')).value).toBe(false)
    app.feature = true
    storyGuides.value = { building: false, served: false }
    expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(false)
    expect(useStoryGuideTabAvailability(() => book('m4b')).value).toBe(false)
    storyGuides.value = { building: false, served: true }
    expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(true)
    storyGuides.value = { building: true, served: false }
    expect(useStoryGuideTabAvailability(() => book('m4b')).value).toBe(true)
  })
  it('shows the tab for eligible importers when there are no builds or guides', () => {
    storyGuides.value = { building: false, served: false }
    app.files = true
    try {
      const available = useStoryGuideTabAvailability(() => book('epub'))
      expect(available.value).toBe(false)
      hasPermission.mockReturnValue(true)
      expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(true)
      isDemoRestrictedAccount.value = true
      expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(false)
    } finally {
      isDemoRestrictedAccount.value = false
      hasPermission.mockReturnValue(false)
      app.files = false
    }
  })
})

describe('useStoryGuideCardOnDetails', () => {
  function cardShown(provided?: boolean) {
    let shown = false
    const Probe = defineComponent({
      setup() {
        const card = useStoryGuideCardOnDetails()
        return () => {
          shown = card.value
          return h('i')
        }
      },
    })
    mount(Probe, { global: { provide: provided === undefined ? {} : { [STORY_GUIDE_TAB_AVAILABLE as symbol]: ref(provided) } } })
    return shown
  }

  it('drops the Details card while the Story Guide tab shows and keeps it without the tab', () => {
    expect(cardShown(true)).toBe(false)
    expect(cardShown(false)).toBe(true)
    expect(cardShown()).toBe(true)
  })
})

describe('Publish to Guide Hub', () => {
  it('is never offered on the Details card, even for a guide built here with guide files on', () => {
    const status: StoryGuideStatus = {
      fileId: 812,
      textKey: 'a'.repeat(64),
      canManage: true,
      build: { allowed: true },
      guide: { builtAt: '2026-11-09T18:20:00.000Z', models: {}, coverage: 1, format: 1, outdated: false, modelsChanged: false },
      job: null,
    }
    const presentation = storyGuidePresentation({ status, exports: true, imports: true })
    expect(presentation.canPublish).toBe(false)
    expect(presentation.menu).toContain('export')
    expect(storyGuideMenu(presentation)).not.toContain('publish')
    expect(storyGuideMenu(presentation, true)).not.toContain('copyLink')
  })
})
