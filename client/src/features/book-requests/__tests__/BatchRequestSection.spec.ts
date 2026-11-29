import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { BatchUnitView, BookRequestItem } from '@bookorbit/types'

const fetchUnits = vi.fn<(id: number) => Promise<BatchUnitView[]>>()
const retry = vi.fn<(id: number) => Promise<string | null>>()
const toastError = vi.hoisted(() => vi.fn<(message: string, options?: unknown) => void>())
const changeListeners: Array<() => void> = []

vi.mock('vue-sonner', () => ({ toast: { error: toastError, success: vi.fn<() => void>() } }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }))
vi.mock('../composables/useBatchGrab', () => ({ useBatchGrab: () => ({ fetchUnits, retry, retrying: ref(false) }) }))
vi.mock('../composables/useBookRequestProgress', () => ({
  useBookRequestProgress: () => ({ onRequestsChanged: (fn: () => void) => changeListeners.push(fn) }),
}))
vi.mock('../composables/useCoalescedRefresh', () => ({ useCoalescedRefresh: (fn: () => void) => fn }))

import BatchRequestSection from '../components/BatchRequestSection.vue'

function batchRequest(overrides: Partial<BookRequestItem> = {}): BookRequestItem {
  return { id: 5, kind: 'batch', status: 'importing', statusReason: null, ...overrides } as BookRequestItem
}

function unit(index: number, status: BatchUnitView['status']): BatchUnitView {
  return {
    unitIndex: index,
    title: `Book ${index}`,
    primaryPath: `Pack/${index}.epub`,
    mediaKind: 'ebook',
    sizeBytes: null,
    status,
    bookDockFileId: null,
    errorMessage: null,
  }
}

function mountSection(request: BookRequestItem, canFulfil = true) {
  return mount(BatchRequestSection, { props: { request, canFulfil } })
}

const findRetry = (wrapper: ReturnType<typeof mountSection>) => wrapper.findAll('button').find((button) => button.text() === 'Retry import')

describe('BatchRequestSection', () => {
  beforeEach(() => {
    changeListeners.length = 0
    fetchUnits.mockReset()
    retry.mockReset()
    toastError.mockReset()
    fetchUnits.mockResolvedValue([])
  })

  it('loads units for the batch and refreshes them on book-requests:changed', async () => {
    fetchUnits.mockResolvedValueOnce([unit(0, 'in_dock'), unit(1, 'placing')])
    const wrapper = mountSection(batchRequest())
    await flushPromises()

    expect(fetchUnits).toHaveBeenCalledWith(5)
    expect(wrapper.text()).toContain('Book 1')
    expect(wrapper.text()).toContain('Placing')

    fetchUnits.mockResolvedValueOnce([unit(0, 'in_dock'), unit(1, 'in_dock')])
    for (const listener of changeListeners) listener()
    await flushPromises()

    expect(fetchUnits).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('Placing')
  })

  it('reads the units again when another batch opens in its place', async () => {
    fetchUnits.mockResolvedValueOnce([unit(0, 'placing')])
    const wrapper = mountSection(batchRequest())
    await flushPromises()

    fetchUnits.mockResolvedValueOnce([])
    await wrapper.setProps({ request: batchRequest({ id: 6 }) })
    await flushPromises()

    expect(fetchUnits).toHaveBeenLastCalledWith(6)
    expect(wrapper.text()).not.toContain('Book 0')
  })

  it('offers Retry import on a failed batch to someone who may fulfil it, with its helper text', async () => {
    const wrapper = mountSection(batchRequest({ status: 'failed', batch: { total: 3, inDock: 0, filed: 0, failed: 1, discarded: 2 } }))
    await flushPromises()

    expect(findRetry(wrapper)).toBeDefined()
    expect(wrapper.text()).toContain('Imports the books again from the files already downloaded. Nothing downloads again.')
    expect(wrapper.text()).toContain('Retry skips 2 discarded books.')
  })

  it.each([
    ['a viewer who may not fulfil it', batchRequest({ status: 'failed' }), false],
    ['a batch that has not failed', batchRequest(), true],
  ])('hides Retry import for %s', async (_label, request, canFulfil) => {
    const wrapper = mountSection(request, canFulfil)
    await flushPromises()

    expect(findRetry(wrapper)).toBeUndefined()
  })

  it('calls retry with the request id and stays quiet on success', async () => {
    retry.mockResolvedValue(null)
    const wrapper = mountSection(batchRequest({ status: 'failed' }))
    await flushPromises()

    await findRetry(wrapper)!.trigger('click')
    await flushPromises()

    expect(retry).toHaveBeenCalledWith(5)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('shows the server message when the retry is refused', async () => {
    retry.mockResolvedValue('The download client no longer has this torrent, so there is nothing to import. Send the batch again.')
    const wrapper = mountSection(batchRequest({ status: 'failed' }))
    await flushPromises()

    await findRetry(wrapper)!.trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('Could not retry the import', {
      description: 'The download client no longer has this torrent, so there is nothing to import. Send the batch again.',
    })
  })
})
