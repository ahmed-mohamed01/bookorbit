import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WebListsSettings, WebListsStatus } from '../api/web-lists'

const mocks = vi.hoisted(() => ({
  settings: vi.fn<() => Promise<WebListsSettings>>(),
  save: vi.fn<(settings: WebListsSettings) => Promise<WebListsSettings>>(),
  status: vi.fn<() => Promise<WebListsStatus>>(),
  run: vi.fn<() => Promise<{ started: boolean }>>(),
  toastError: vi.fn<(message: string) => void>(),
}))
vi.mock('../api/web-lists', async (original) => ({
  ...(await original<typeof import('../api/web-lists')>()),
  fetchWebListsSettings: mocks.settings,
  saveWebListsSettings: mocks.save,
  fetchWebListsStatus: mocks.status,
  runWebLists: mocks.run,
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>(), error: mocks.toastError } }))

import DiscoverAiSettings from './DiscoverAiSettings.vue'

const SAVED: WebListsSettings = {
  enabled: true,
  searchUrl: 'http://192.168.1.10:8082',
  modelUrl: 'http://192.168.1.10:11434',
  model: 'qwen3:8b',
  localJobs: ['reviews', 'lists'],
  localTimeoutSeconds: 120,
}

async function open() {
  const wrapper = mount(DiscoverAiSettings, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  return wrapper
}

describe('DiscoverAiSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.settings.mockResolvedValue(SAVED)
    mocks.save.mockImplementation((settings) => Promise.resolve(settings))
    mocks.status.mockResolvedValue({ running: false, nextRunAt: null, last: null })
  })

  it('saves the jobs given to Ollama, the time limit and an emptied address together', async () => {
    const wrapper = await open()
    const save = wrapper.get('[data-testid="discover-ai-save"]')
    expect(save.attributes('disabled')).toBeDefined()
    await wrapper.get('#discover-ai-job-feel').trigger('click')
    await wrapper.get('#discover-ai-job-lists').trigger('click')
    await wrapper.get('#discover-ai-timeout').setValue('60')
    await wrapper.get('#discover-ai-search').setValue('')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ ...SAVED, searchUrl: null, localJobs: ['reviews', 'feel'], localTimeoutSeconds: 60 })
    expect(save.attributes('disabled')).toBeDefined()
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('does not save a time limit out of range', async () => {
    const wrapper = await open()
    for (const value of ['5', '301', '']) {
      await wrapper.get('#discover-ai-timeout').setValue(value)
      await wrapper.get('form').trigger('submit')
    }
    expect(mocks.save).not.toHaveBeenCalled()
    expect(wrapper.get('#discover-ai-timeout-error').text()).not.toBe('')
  })

  it('keeps what was typed and says why when the server refuses it', async () => {
    mocks.save.mockRejectedValue(new Error('Server URLs must be http or https'))
    const wrapper = await open()
    await wrapper.get('#discover-ai-ollama').setValue('http://elsewhere:11434')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.toastError).toHaveBeenCalledWith('Server URLs must be http or https')
    expect(wrapper.get<HTMLInputElement>('#discover-ai-ollama').element.value).toBe('http://elsewhere:11434')
  })

  it('offers a retry when the settings do not load', async () => {
    mocks.settings.mockRejectedValueOnce(new Error(''))
    const wrapper = await open()
    expect(wrapper.find('form').exists()).toBe(false)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(true)
  })
})
