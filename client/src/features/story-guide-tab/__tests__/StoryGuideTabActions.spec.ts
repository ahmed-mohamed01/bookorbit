import { mount, RouterLinkStub } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookDetail, StoryGuideStatus } from '@bookorbit/types'
import { storyGuidePresentation } from '@/features/story-guide/lib/story-guide-presentation'
import StoryGuideTabContent from '../components/StoryGuideTabContent.vue'
import type { useStoryGuideTabStatus } from '../composables/useStoryGuideTabStatus'

const { perform } = vi.hoisted(() => ({ perform: vi.fn<ReturnType<typeof useStoryGuideTabStatus>['perform']>() }))
const status = ref<StoryGuideStatus | null>(null)
vi.mock('../composables/useStoryGuideTabStatus', () => ({
  useStoryGuideTabStatus: () => ({
    status,
    presentation: computed(() => storyGuidePresentation({ status: status.value })),
    pending: ref(null),
    mayBuild: computed(() => status.value?.canManage ?? false),
    perform,
  }),
}))
vi.mock('../composables/useStoryGuideTab', () => ({
  useStoryGuideTab: () => ({ section: ref('recap'), guide: ref(null), recap: ref(null), view: ref(null), stopAt: ref(null) }),
}))

const empty = {
  fileId: 3,
  textKey: 'key',
  canManage: true,
  build: { allowed: false, reason: 'off' },
  guide: null,
  job: null,
} satisfies StoryGuideStatus
const built = { ...empty, guide: { builtAt: '2026-12-01T00:00:00Z', coverage: 1, format: 1, outdated: false, modelsChanged: false } }
const offer = { source: { bookId: 2, fileId: 4, title: 'Other edition', format: 'epub' }, located: 0.95, gap: false, missing: [], skipped: false }

function mountTab() {
  return mount(StoryGuideTabContent, {
    props: { book: { id: 1, title: 'This edition', coverSource: null } as BookDetail },
    global: {
      stubs: {
        RouterLink: RouterLinkStub,
        DropdownMenu: { template: '<div><slot /></div>' },
        DropdownMenuTrigger: { template: '<div><slot /></div>' },
        DropdownMenuContent: { template: '<div><slot /></div>' },
        DropdownMenuItem: { emits: ['select'], template: '<button @click="$emit(\'select\')"><slot /></button>' },
      },
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  status.value = empty
})

describe('Story Guide tab actions', () => {
  it.each(['useOffer', 'skipOffer'])('shows the copy offer at the top and sends %s', async (action) => {
    status.value = { ...empty, offer }
    const tab = mountTab()
    const notice = tab.get('[data-testid="story-guide-tab-offer"]')
    expect(tab.element.firstElementChild).toBe(notice.element)
    expect(notice.text()).toContain('Other edition')
    await notice.get(`[data-action="${action}"]`).trigger('click')
    expect(perform).toHaveBeenCalledWith(action)
  })

  it.each([
    ['until when a build waits for the allowed hours', new Date(Date.now() + 3_600_000).toISOString(), 'only at set hours'],
    ['that a build waits its turn', null, 'waiting to start'],
  ])('says %s', (_case, startsAt, text) => {
    status.value = { ...empty, job: { id: 'job', kind: 'build', state: 'queued', startsAt, queuedAhead: 0 } as unknown as StoryGuideStatus['job'] }
    expect(mountTab().get('[data-testid="story-guide-tab-empty"]').text()).toContain(text)
  })

  it('offers the guide actions from the menu to those who can manage guides only', async () => {
    status.value = built
    const tab = mountTab()
    expect(tab.findAll('[data-action]').map((item) => item.attributes('data-action'))).toEqual(['delete'])
    status.value = { ...built, canManage: false }
    await tab.vm.$nextTick()
    expect(tab.find('[data-testid="story-guide-tab-menu"]').exists()).toBe(false)
  })
})
