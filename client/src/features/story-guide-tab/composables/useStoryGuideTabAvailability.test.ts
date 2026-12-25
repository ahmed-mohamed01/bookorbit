import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { BookDetail } from '@bookorbit/types'
import { STORY_GUIDE_TAB_AVAILABLE, useStoryGuideCardOnDetails, useStoryGuideTabAvailability } from './useStoryGuideTabAvailability'

const app = vi.hoisted(() => ({ feature: true }))
const storyGuides = ref<{ building: boolean; served: boolean } | null>(null)

vi.mock('@/features/settings/composables/useAppInfo', () => ({
  useAppInfo: () => ({
    ensureAppInfo: vi.fn<() => Promise<void>>(),
    supportsFeature: () => app.feature,
    storyGuides,
  }),
}))

const publicDemo = ref(false)
vi.mock('@/composables/usePublicDemo', () => ({ usePublicDemo: () => ({ publicDemo }) }))

function book(format: string, role = 'primary') {
  return { files: [{ format, role }] } as BookDetail
}

describe('useStoryGuideTabAvailability', () => {
  it('shows the tab for a book a guide can be built from', () => {
    expect(useStoryGuideTabAvailability(() => book('epub')).value).toBe(true)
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
})

describe('useStoryGuideTabAvailability in a public demo', () => {
  it('hides the tab from demo visitors', () => {
    const available = useStoryGuideTabAvailability(() => book('epub'))
    expect(available.value).toBe(true)
    publicDemo.value = true
    expect(available.value).toBe(false)
    publicDemo.value = false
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
