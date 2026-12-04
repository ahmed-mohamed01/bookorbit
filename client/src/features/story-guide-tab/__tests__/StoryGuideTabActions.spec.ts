import { mount, RouterLinkStub } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookDetail, StoryGuideStatus } from '@bookorbit/types'
import { storyGuidePresentation } from '@/features/story-guide/lib/story-guide-presentation'
import StoryGuideExportDialog from '@/features/story-guide/components/sharing/StoryGuideExportDialog.vue'
import StoryGuideTabContent from '../components/StoryGuideTabContent.vue'
import type { useStoryGuideTabStatus } from '../composables/useStoryGuideTabStatus'

const { perform, start, resume } = vi.hoisted(() => ({
  perform: vi.fn<ReturnType<typeof useStoryGuideTabStatus>['perform']>(),
  start: vi.fn<() => void>(),
  resume: vi.fn<(id: number) => void>(),
}))
const status = ref<StoryGuideStatus | null>(null)
const imports = ref(true)
const exports = ref(true)
vi.mock('../composables/useStoryGuideTabStatus', () => ({
  useStoryGuideTabStatus: () => ({
    status,
    presentation: computed(() => storyGuidePresentation({ status: status.value, imports: imports.value, exports: exports.value })),
    pending: ref(null),
    mayBuild: computed(() => status.value?.canManage ?? false),
    perform,
    refresh: vi.fn<() => Promise<void>>(),
  }),
}))
vi.mock('../composables/useStoryGuideTab', () => ({
  useStoryGuideTab: () => ({ section: ref('recap'), guide: ref(null), recap: ref(null), view: ref(null), stopAt: ref(null) }),
}))
vi.mock('@/features/story-guide/composables/useStoryGuideImport', () => ({
  useStoryGuideImport: () => ({ start, resume }),
}))

const empty = {
  fileId: 3,
  textKey: 'key',
  canManage: true,
  build: { allowed: false, reason: 'off' },
  guide: null,
  job: null,
} satisfies StoryGuideStatus
const builtAt = '2026-12-01T00:00:00Z'
const built = { ...empty, guide: { builtAt, coverage: 1, format: 1, outdated: false, modelsChanged: false } }
const previous = { tag: 'old', builtAt, until: '2026-12-31T00:00:00Z', imported: false }
const pendingImport = { id: 15, status: 'choose', fileName: 'guide' } as const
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
        StoryGuideExportDialog: true,
        StoryGuideImportDialog: true,
      },
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  status.value = empty
  imports.value = true
  exports.value = true
})

describe('Story Guide tab sharing actions', () => {
  it.each(['useOffer', 'skipOffer'])('shows the copy offer at the top and sends %s', async (action) => {
    status.value = { ...empty, offer }
    const tab = mountTab()
    const notice = tab.get('[data-testid="story-guide-tab-offer"]')
    expect(tab.element.firstElementChild).toBe(notice.element)
    expect(notice.text()).toContain('Other edition')
    await notice.get(`[data-action="${action}"]`).trigger('click')
    expect(perform).toHaveBeenCalledWith(action)
  })

  it('shows a pending import, lets it finish checking, then opens the comparison flow', async () => {
    status.value = { ...built, pendingImport: { ...pendingImport, status: 'checking' } }
    const tab = mountTab()
    const notice = tab.get('[data-testid="story-guide-tab-pending-import"]')
    expect(tab.element.firstElementChild).toBe(notice.element)
    expect(notice.find('button').exists()).toBe(false)
    status.value = { ...built, pendingImport }
    await tab.vm.$nextTick()
    await notice.get('[data-action="decideImport"]').trigger('click')
    expect(resume).toHaveBeenCalledWith(15)
  })

  it('uses the actions menu to restore, open export, and start import', async () => {
    status.value = { ...built, previous }
    const tab = mountTab()
    await tab.get('[data-action="restore"]').trigger('click')
    expect(perform).toHaveBeenCalledWith('restore')
    await tab.get('[data-action="export"]').trigger('click')
    expect(tab.getComponent(StoryGuideExportDialog).props()).toMatchObject({ open: true, bookId: 1, fileId: 3, bookTitle: 'This edition' })
    await tab.get('[data-action="import"]').trigger('click')
    expect(start).toHaveBeenCalledOnce()
  })

  it('offers import in the empty panel when builds are off', async () => {
    const tab = mountTab()
    const panel = tab.get('[data-testid="story-guide-tab-empty"]')
    expect(panel.find('[data-testid="story-guide-tab-import-hint"]').exists()).toBe(true)
    await panel.get('[data-action="import"]').trigger('click')
    expect(start).toHaveBeenCalledOnce()
    imports.value = false
    await tab.vm.$nextTick()
    expect(tab.find('[data-testid="story-guide-tab-import-hint"]').exists()).toBe(false)
  })

  it('shares the card gates for management and file features', async () => {
    status.value = { ...built, canManage: false, previous, pendingImport }
    const tab = mountTab()
    expect(tab.find('[data-testid="story-guide-tab-menu"]').exists()).toBe(false)
    expect(tab.find('[data-testid="story-guide-tab-pending-import"]').exists()).toBe(false)
    status.value = { ...built, previous, pendingImport }
    imports.value = false
    await tab.vm.$nextTick()
    expect(tab.find('[data-action="restore"]').exists()).toBe(false)
    expect(tab.find('[data-action="import"]').exists()).toBe(false)
    expect(tab.find('[data-action="decideImport"]').exists()).toBe(false)
    expect(tab.find('[data-action="export"]').exists()).toBe(true)
    exports.value = false
    await tab.vm.$nextTick()
    expect(tab.find('[data-action="export"]').exists()).toBe(false)
  })
})
