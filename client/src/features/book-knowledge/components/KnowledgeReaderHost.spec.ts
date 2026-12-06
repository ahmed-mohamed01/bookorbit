import { ref, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BookKnowledgePassage } from '@bookorbit/types'
import KnowledgeReaderHost from './KnowledgeReaderHost.vue'

const supported = vi.hoisted(() => ({ value: true }))
vi.mock('@/features/delivery/composables/useReadAloudDelivery', async () => {
  const { ref: vueRef } = await import('vue')
  return { useReadAloudDelivery: () => ({ supported: vueRef(supported.value) }) }
})
type GuideRefs = { available: Ref<boolean>; guideFileId: Ref<number | undefined>; view: Ref<unknown>; loading: Ref<boolean> }
const guide = vi.hoisted(() => ({
  available: false,
  refresh: vi.fn<() => Promise<void>>(),
  last: null as GuideRefs | null,
}))
vi.mock('@/features/story-guide-tab/composables/useReaderStoryGuide', async () => {
  const { ref: vueRef } = await import('vue')
  return {
    useReaderStoryGuide: () => {
      const refs = {
        available: vueRef(guide.available),
        guideFileId: vueRef<number | undefined>(guide.available ? 7 : undefined),
        view: vueRef<unknown>(null),
        loading: vueRef(false),
      }
      guide.last = refs
      return {
        ...refs,
        status: vueRef(guide.available ? { fileId: 7 } : null),
        position: vueRef(3),
        error: vueRef(false),
        refresh: guide.refresh,
      }
    },
  }
})
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { fileId: '9' } }) }))
vi.mock('@/features/story-guide-tab/components/StoryGuideReaderPanel.vue', () => ({
  default: {
    name: 'StoryGuideReaderPanel',
    props: ['view', 'bookId', 'fileId', 'guideFileId', 'position', 'loading', 'error'],
    emits: ['jump', 'close', 'retry'],
    template: '<div />',
  },
}))
vi.mock('./BookKnowledgePanel.vue', () => ({
  default: {
    name: 'BookKnowledgePanel',
    props: ['bookId', 'chapters', 'navigationLocked', 'sessionScope'],
    emits: ['jump', 'close'],
    template: '<div />',
  },
}))

const passage: BookKnowledgePassage = {
  number: 1,
  text: 'The amber engine hummed.',
  ordinals: [3],
  spineIndex: 2,
  paragraphIndex: 0,
  href: 'ch3.xhtml',
}
const wrappers: ReturnType<typeof mount>[] = []
function host(overrides: Record<string, unknown> = {}) {
  const progress = { cfi: ref<string | null>('epubcfi(/6/2!/4/2)'), fraction: ref(0.2), save: vi.fn<() => void>() }
  const props = {
    bookId: 4,
    epub: true,
    chapters: [],
    navigationLocked: false,
    view: null,
    canNavigate: vi.fn<() => boolean>(() => true),
    goTo: vi.fn<(target: string) => Promise<void>>(async () => {}),
    goToFraction: vi.fn<(fraction: number) => Promise<void>>(async () => {}),
    navigateToTarget: vi.fn<(target: string) => Promise<void>>(async () => {}),
    progress,
    ...overrides,
  }
  const wrapper = mount(KnowledgeReaderHost, { props })
  wrappers.push(wrapper)
  return { wrapper, props, progress }
}
type Exposed = { available: boolean; isOpen: boolean; visitActive: boolean; toggle(): void; close(): void }
const exposed = (wrapper: ReturnType<typeof mount>) => wrapper.vm as unknown as Exposed

describe('KnowledgeReaderHost', () => {
  afterEach(() => {
    wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
    supported.value = true
    guide.available = false
    guide.refresh.mockReset()
    guide.last = null
  })
  it('is available only for EPUBs when the server feature is on', () => {
    expect(exposed(host().wrapper).available).toBe(true)
    expect(exposed(host({ epub: false }).wrapper).available).toBe(false)
    supported.value = false
    expect(exposed(host().wrapper).available).toBe(false)
  })
  it('opens the panel, tells the reader, and closes it again', async () => {
    const { wrapper } = host()
    exposed(wrapper).toggle()
    await flushPromises()
    expect(wrapper.emitted('open')).toHaveLength(1)
    expect(exposed(wrapper).isOpen).toBe(true)
    expect(wrapper.findComponent({ name: 'BookKnowledgePanel' }).exists()).toBe(true)
    exposed(wrapper).close()
    await flushPromises()
    expect(exposed(wrapper).isOpen).toBe(false)
    expect(wrapper.findComponent({ name: 'BookKnowledgePanel' }).exists()).toBe(false)
  })
  it('jumps to a passage as a visit, then returns to the saved place', async () => {
    const { wrapper, props } = host()
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'BookKnowledgePanel' }).vm.$emit('jump', passage)
    await flushPromises()
    expect(props.navigateToTarget).toHaveBeenCalledWith('ch3.xhtml')
    expect(exposed(wrapper).visitActive).toBe(true)
    expect(exposed(wrapper).isOpen).toBe(false)
    const back = wrapper.findAll('button').find((button) => button.text() === 'Back to where you were')!
    await back.trigger('click')
    await flushPromises()
    expect(props.goTo).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)')
    expect(exposed(wrapper).visitActive).toBe(false)
  })
  it('restores by fraction without a CFI and saves when continuing from the passage', async () => {
    const { wrapper, props, progress } = host()
    progress.cfi.value = null
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'BookKnowledgePanel' }).vm.$emit('jump', passage)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Continue from here')!
      .trigger('click')
    expect(progress.save).toHaveBeenCalledTimes(1)
    expect(exposed(wrapper).visitActive).toBe(false)
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'BookKnowledgePanel' }).vm.$emit('jump', passage)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Back to where you were')!
      .trigger('click')
    await flushPromises()
    expect(props.goToFraction).toHaveBeenCalledWith(0.2)
  })
  it('opens the story guide panel when the book has a guide', async () => {
    guide.available = true
    supported.value = false
    const { wrapper } = host()
    expect(exposed(wrapper).available).toBe(true)
    exposed(wrapper).toggle()
    await flushPromises()
    expect(guide.refresh).toHaveBeenCalledTimes(1)
    const panel = wrapper.findComponent({ name: 'StoryGuideReaderPanel' })
    expect(panel.exists()).toBe(true)
    expect(panel.props()).toMatchObject({ bookId: 4, fileId: 9, guideFileId: 7, position: 3, loading: false, error: false })
    expect(wrapper.findComponent({ name: 'BookKnowledgePanel' }).exists()).toBe(false)
    panel.vm.$emit('retry')
    expect(guide.refresh).toHaveBeenCalledTimes(2)
    panel.vm.$emit('close')
    await flushPromises()
    expect(exposed(wrapper).isOpen).toBe(false)
  })
  it('refreshes when the guide status lands after the drawer opened', async () => {
    guide.available = true
    supported.value = false
    const { wrapper } = host()
    const refs = guide.last!
    refs.available.value = false
    refs.guideFileId.value = undefined
    exposed(wrapper).toggle()
    await flushPromises()
    expect(guide.refresh).not.toHaveBeenCalled()
    guide.refresh.mockImplementation(async () => {
      refs.loading.value = true
    })
    refs.guideFileId.value = 7
    refs.available.value = true
    await flushPromises()
    expect(guide.refresh).toHaveBeenCalledTimes(1)
    const panel = wrapper.findComponent({ name: 'StoryGuideReaderPanel' })
    expect(panel.props()).toMatchObject({ view: null, loading: true })
    const view = { byKey: new Map() }
    refs.view.value = view
    refs.loading.value = false
    await flushPromises()
    expect(wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).props()).toMatchObject({ view, loading: false })
  })
  it('does not refresh when the guide status lands while the drawer is closed', async () => {
    guide.available = true
    host()
    const refs = guide.last!
    refs.available.value = false
    await flushPromises()
    refs.available.value = true
    await flushPromises()
    expect(guide.refresh).not.toHaveBeenCalled()
  })
  it('keeps the Book Knowledge panel without a guide', async () => {
    const { wrapper } = host()
    exposed(wrapper).toggle()
    await flushPromises()
    expect(guide.refresh).not.toHaveBeenCalled()
    expect(wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'BookKnowledgePanel' }).exists()).toBe(true)
  })
  it('a jump starts a visit and navigates', async () => {
    guide.available = true
    const { wrapper, props } = host()
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).vm.$emit('jump', 'epubcfi(/6/8!/4/2)')
    await flushPromises()
    expect(props.navigateToTarget).toHaveBeenCalledWith('epubcfi(/6/8!/4/2)')
    expect(exposed(wrapper).visitActive).toBe(true)
    expect(exposed(wrapper).isOpen).toBe(false)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Back to where you were')!
      .trigger('click')
    await flushPromises()
    expect(props.goTo).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)')
  })
  it('ignores a story guide jump while the reader cannot navigate', async () => {
    guide.available = true
    const { wrapper, props } = host({ canNavigate: vi.fn<() => boolean>(() => false) })
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).vm.$emit('jump', 'epubcfi(/6/8!/4/2)')
    await flushPromises()
    expect(props.navigateToTarget).not.toHaveBeenCalled()
    expect(exposed(wrapper).visitActive).toBe(false)
    expect(exposed(wrapper).isOpen).toBe(true)
  })
  it('ends the visit when a story guide jump fails to move', async () => {
    guide.available = true
    const navigateToTarget = vi.fn<(target: string) => Promise<void>>(() => Promise.reject(new Error('no section')))
    const { wrapper } = host({ navigateToTarget })
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).vm.$emit('jump', 'epubcfi(/6/8!/4/2)')
    await flushPromises()
    expect(navigateToTarget).toHaveBeenCalledOnce()
    expect(exposed(wrapper).visitActive).toBe(false)
    expect(exposed(wrapper).isOpen).toBe(true)
  })
  it('keeps an earlier visit when a later story guide jump fails', async () => {
    guide.available = true
    const navigateToTarget = vi.fn<(target: string) => Promise<void>>(async () => {})
    const { wrapper, props } = host({ navigateToTarget })
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).vm.$emit('jump', 'epubcfi(/6/8!/4/2)')
    await flushPromises()
    navigateToTarget.mockRejectedValueOnce(new Error('no section'))
    exposed(wrapper).toggle()
    await flushPromises()
    wrapper.findComponent({ name: 'StoryGuideReaderPanel' }).vm.$emit('jump', 'epubcfi(/6/10!/4/2)')
    await flushPromises()
    expect(exposed(wrapper).visitActive).toBe(true)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Back to where you were')!
      .trigger('click')
    await flushPromises()
    expect(props.goTo).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)')
  })
})
