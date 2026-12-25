import { flushPromises, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { BookRequestItem } from '@bookorbit/types'

const { hasPermission } = vi.hoisted(() => ({ hasPermission: vi.fn<(permission: string) => boolean>(() => false) }))
const requestRef = ref<BookRequestItem | null>(null)
let calls = 0

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<() => void>(), success: vi.fn<() => void>() } }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '5' } }),
  useRouter: () => ({ push: vi.fn<(to: unknown) => void>(), replace: vi.fn<(to: unknown) => void>() }),
}))
vi.mock('../composables/useBookRequestDetail', () => ({
  useBookRequestDetail: () => ({
    request: calls++ === 0 ? requestRef : ref(null),
    loading: ref(false),
    error: ref(null),
    fetchRequest: vi.fn<() => Promise<void>>(async () => {}),
    setRequest: vi.fn<(item: BookRequestItem) => void>(),
  }),
}))
vi.mock('../composables/useBookRequestProgress', () => ({
  useBookRequestProgress: () => ({
    progressByRequest: ref({}),
    onRequestsChanged: vi.fn<(fn: () => void) => void>(),
    pruneSettledProgress: vi.fn<() => void>(),
  }),
}))
vi.mock('../composables/useCoalescedRefresh', () => ({ useCoalescedRefresh: (fn: () => void) => fn }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission }) }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1 }) }) }))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([]), fetchLibraries: vi.fn<() => Promise<void>>() }),
}))
vi.mock('../composables/useRequestDestinationDefault', () => ({
  requestLanguageOptions: () => [],
  useRequestDestinationDefault: () => ({
    load: vi.fn<() => Promise<void>>(),
    defaultFor: vi.fn<() => unknown>(),
    resolveDestination: () => ({ libraryId: null, folderId: null }),
  }),
}))

import RequestDetailPanel from '../components/RequestDetailPanel.vue'

function batchRequest(): BookRequestItem {
  return {
    id: 5,
    userId: 1,
    requesterUsername: 'u',
    requesterName: 'U',
    title: 'Discworld',
    subtitle: null,
    authors: [],
    seriesName: null,
    seriesIndex: null,
    narrator: null,
    isbn10: null,
    isbn13: null,
    publishedYear: null,
    language: null,
    coverUrl: null,
    providerKey: null,
    providerId: null,
    metadataSources: [],
    mediaKind: 'ebook',
    status: 'importing',
    preferredFormats: [],
    note: null,
    targetLibraryId: null,
    targetLibraryName: null,
    targetFolderId: null,
    decidedByUserId: null,
    decidedByUsername: null,
    decidedByName: null,
    decidedAt: null,
    decisionNote: null,
    matchedBookId: null,
    bookDockFileId: null,
    kind: 'batch',
    batch: { total: 2, filed: 0, inDock: 1, failed: 0, discarded: 0 },
    selfServe: false,
    fulfillerUserId: null,
    statusReason: null,
    failureCode: null,
    failureMeta: null,
    subscribers: [],
    download: null,
    dismissed: false,
    companionRequestId: null,
    targetBookId: null,
    createdAt: '2026-09-29T12:00:00.000Z',
    updatedAt: '2026-09-29T12:00:00.000Z',
  } as BookRequestItem
}

describe('RequestDetailPanel batch units', () => {
  beforeEach(() => {
    calls = 0
    hasPermission.mockImplementation(() => false)
    requestRef.value = batchRequest()
  })

  it.each([
    [2, 'Batch · 2 books'],
    [1, 'Batch · 1 book'],
    [0, 'Batch · 0 books'],
    [null, 'Batch'],
  ])('labels an authorless batch with total %s', async (total, expected) => {
    requestRef.value = { ...batchRequest(), batch: total === null ? null : { total: total as number, filed: 0, inDock: 0, failed: 0, discarded: 0 } }
    const wrapper = shallowMount(RequestDetailPanel)
    await flushPromises()
    expect(wrapper.text()).toContain(expected)
    expect(wrapper.text()).not.toContain('Author unknown')
  })

  it.each([
    ['failed', 'failed'],
    ['downloading', 'downloading'],
  ] as const)('offers no single-request grab, upload or download cancel on a %s batch', async (status, downloadStatus) => {
    hasPermission.mockImplementation(() => true)
    requestRef.value = {
      ...batchRequest(),
      status,
      targetLibraryId: 3,
      download: { id: 9, status: downloadStatus } as BookRequestItem['download'],
    }
    const wrapper = shallowMount(RequestDetailPanel, { global: { stubs: { Button: false, Primitive: false } } })
    await flushPromises()

    const labels = wrapper.findAll('button').map((button) => button.text())
    expect(labels).not.toContain('Cancel download')
    expect(labels).not.toContain('Pick release')
    expect(labels).not.toContain('Try another release')
    expect(labels).not.toContain('Upload files')
  })

  it('hands a batch request to the batch section with its fulfil right', async () => {
    hasPermission.mockImplementation(() => true)
    const wrapper = shallowMount(RequestDetailPanel)
    await flushPromises()

    const section = wrapper.findComponent({ name: 'BatchRequestSection' })
    expect(section.exists()).toBe(true)
    expect(section.props()).toMatchObject({ request: expect.objectContaining({ id: 5 }), canFulfil: true })
  })

  it('shows no batch section for a single request', async () => {
    requestRef.value = { ...batchRequest(), kind: 'single', batch: null }
    const wrapper = shallowMount(RequestDetailPanel)
    await flushPromises()

    expect(wrapper.findComponent({ name: 'BatchRequestSection' }).exists()).toBe(false)
  })
})
