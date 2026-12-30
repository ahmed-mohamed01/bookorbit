import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { DEFAULT_DISCOVERY_CONFIG, Permission } from '@bookorbit/types'

import type { WebListsSettings, WebListsStatus } from '../api/web-lists'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  can: vi.fn<(permission: string) => boolean>(),
  settings: vi.fn<() => Promise<WebListsSettings>>(),
  save: vi.fn<(settings: WebListsSettings) => Promise<WebListsSettings>>(),
  status: vi.fn<() => Promise<WebListsStatus>>(),
  run: vi.fn<() => Promise<{ started: boolean }>>(),
  success: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.can }) }))
vi.mock('../api/web-lists', async (original) => ({
  ...(await original<typeof import('../api/web-lists')>()),
  fetchWebListsSettings: mocks.settings,
  saveWebListsSettings: mocks.save,
  fetchWebListsStatus: mocks.status,
  runWebLists: mocks.run,
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

import FieldRulesSaveBar from '@/features/settings/metadata-preferences/components/FieldRulesSaveBar.vue'
import DiscoverySettingsPage from './DiscoverySettingsPage.vue'

const WEB: WebListsSettings = {
  enabled: true,
  searchUrl: 'http://192.168.1.10:8082',
  modelUrl: 'http://192.168.1.10:11434',
  model: 'qwen3:8b',
  localJobs: ['reviews', 'lists'],
  localTimeoutSeconds: 120,
  collider: false,
}

async function open() {
  const wrapper = mount(DiscoverySettingsPage, { global: { stubs: { RouterLink: RouterLinkStub } }, attachTo: document.body })
  await flushPromises()
  const bar = () => wrapper.getComponent(FieldRulesSaveBar)
  return {
    wrapper,
    bar,
    save: async () => {
      bar().vm.$emit('save')
      await flushPromises()
    },
    pick: (job: string, worker: 'fast' | 'ollama') =>
      wrapper.findAll(`[data-job="${job}"] [role="radio"]`)[worker === 'fast' ? 0 : 1]!.trigger('click'),
    worker: (job: string) => wrapper.get(`[data-job="${job}"] [aria-checked="true"]`).text(),
  }
}

describe('DiscoverySettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
    mocks.can.mockReturnValue(true)
    mocks.api.mockImplementation((_url, init) =>
      Promise.resolve(Response.json(init?.body ? JSON.parse(init.body as string) : DEFAULT_DISCOVERY_CONFIG)),
    )
    mocks.settings.mockResolvedValue(WEB)
    mocks.save.mockImplementation((settings) => Promise.resolve(settings))
    mocks.status.mockResolvedValue({ running: false, nextRunAt: null, last: null })
  })

  it('saves the sources, marketplace and places, and leaves the untouched web settings alone', async () => {
    const { wrapper, bar, save } = await open()
    expect(bar().props()).toMatchObject({ dirty: false, unsavedCount: 0 })
    await wrapper.get('#discovery-goodreads').trigger('click')
    await wrapper.get('#discovery-dashboard').trigger('click')
    await wrapper.findAll('[data-testid="discovery-market"] [role="radio"]')[1]!.trigger('click')
    expect(bar().props('unsavedCount')).toBe(3)
    await save()
    const expected = {
      ...DEFAULT_DISCOVERY_CONFIG,
      dashboard: false,
      audible: { enabled: true, domain: 'audible.co.uk' },
      goodreads: { enabled: true },
    }
    expect(JSON.parse(mocks.api.mock.calls.at(-1)![1]!.body as string)).toEqual(expected)
    expect(mocks.save).not.toHaveBeenCalled()
    expect(bar().props('dirty')).toBe(false)
  })

  it('saves who does each AI job and an emptied address, without sending the sources again', async () => {
    const { wrapper, bar, save, pick } = await open()
    await pick('feel', 'ollama')
    await pick('lists', 'fast')
    await wrapper.get('#discover-ai-timeout').setValue('60')
    await wrapper.get('#discover-ai-search').setValue('')
    expect(bar().props('unsavedCount')).toBe(3)
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ ...WEB, searchUrl: null, localJobs: ['reviews', 'feel'], localTimeoutSeconds: 60 })
    expect(mocks.api).toHaveBeenCalledOnce()
    expect(bar().props('dirty')).toBe(false)
  })

  it('turns Collider on, and says when it has been refusing', async () => {
    const { wrapper, save } = await open()
    expect(wrapper.find('[data-testid="discover-ai-collider-blocked"]').exists()).toBe(false)
    await wrapper.get('#discover-ai-collider').trigger('click')
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ ...WEB, collider: true })
    mocks.settings.mockResolvedValue({ ...WEB, collider: true })
    mocks.status.mockResolvedValue({ running: false, nextRunAt: null, last: null, colliderBlocked: true })
    expect((await open()).wrapper.find('[data-testid="discover-ai-collider-blocked"]').exists()).toBe(true)
  })

  it('shows the Fast model on every job without an Ollama address, and remembers the picks', async () => {
    const { wrapper, worker } = await open()
    expect(worker('reviews')).toBe('Ollama')
    await wrapper.get('#discover-ai-ollama').setValue('')
    expect(worker('reviews')).toBe('Fast model')
    expect(wrapper.find('#discover-ai-model').exists()).toBe(false)
    await wrapper.get('#discover-ai-ollama').setValue('http://192.168.1.20:11434')
    expect(worker('reviews')).toBe('Ollama')
  })

  it('blocks saving without a source or with a time limit out of range', async () => {
    const { wrapper, bar, save } = await open()
    await wrapper.get('#discovery-audible').trigger('click')
    expect(wrapper.get('[role="alert"]').text()).toBe('Turn on at least one source, or turn discovery off.')
    expect(bar().props('blocked')).toBe(true)
    await wrapper.get('#discovery-audible').trigger('click')
    for (const value of ['5', '301', '']) {
      await wrapper.get('#discover-ai-timeout').setValue(value)
      expect(bar().props('blocked')).toBe(true)
      await save()
    }
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('saves an emptied Ollama address whatever its hidden fields hold, keeping their saved values', async () => {
    const { wrapper, bar, save } = await open()
    await wrapper.get('#discover-ai-timeout').setValue('5')
    await wrapper.get('#discover-ai-model').setValue('')
    await wrapper.get('#discover-ai-ollama').setValue('')
    expect(bar().props('blocked')).toBe(false)
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ ...WEB, modelUrl: null })
    expect(bar().props('dirty')).toBe(false)
  })

  it('takes no edits while a save is on its way', async () => {
    let answer!: (settings: WebListsSettings) => void
    mocks.save.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { wrapper, save } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    const locked = () =>
      wrapper.get('#discover-ai-search').element.matches(':disabled') && wrapper.get('[data-job="feel"] button').element.matches(':disabled')
    expect(locked()).toBe(false)
    await save()
    expect(locked()).toBe(true)
    answer({ ...WEB, searchUrl: 'http://elsewhere:8082' })
    await flushPromises()
    expect(locked()).toBe(false)
  })

  it('has a submit button, so Enter in a field saves', async () => {
    const { wrapper } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    wrapper.get<HTMLButtonElement>('button[type="submit"]').element.click()
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledOnce()
  })

  it('follows a search until it ends, then offers the next one', async () => {
    vi.useFakeTimers()
    try {
      mocks.run.mockResolvedValue({ started: true })
      const { wrapper } = await open()
      const run = wrapper.get('[data-testid="discover-ai-run"]')
      await run.trigger('click')
      await flushPromises()
      expect(run.attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="discover-ai-last-run"]').text()).toBe('Searching now.')
      const list = { listId: 'web:1', title: 'Best Books', url: 'https://example.com/best', books: ['A'] }
      mocks.status.mockResolvedValue({ running: false, nextRunAt: null, last: { startedAt: new Date().toISOString(), lists: [list] } })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(run.attributes('disabled')).toBeUndefined()
      expect(wrapper.get('[data-testid="discover-ai-found"]').text()).toContain('Best Books')
      const asked = mocks.status.mock.calls.length
      await vi.advanceTimersByTimeAsync(20_000)
      expect(mocks.status).toHaveBeenCalledTimes(asked)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps what was typed when one save fails, and still saves the other', async () => {
    mocks.save.mockRejectedValue(new Error('Server URLs must be http or https'))
    const { wrapper, bar, save } = await open()
    await wrapper.get('#discovery-dashboard').trigger('click')
    await wrapper.get('#discover-ai-ollama').setValue('http://elsewhere:11434')
    await save()
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Server URLs must be http or https')
    expect(mocks.success).not.toHaveBeenCalled()
    expect(wrapper.get<HTMLInputElement>('#discover-ai-ollama').element.value).toBe('http://elsewhere:11434')
    expect(bar().props('unsavedCount')).toBe(1)
  })

  it('puts everything back on discard', async () => {
    const { wrapper, bar, pick, worker } = await open()
    await wrapper.get('#discovery-enabled').trigger('click')
    expect(wrapper.get('#discovery-book').attributes('disabled')).toBeDefined()
    await pick('reviews', 'fast')
    bar().vm.$emit('discard')
    await flushPromises()
    expect(wrapper.get('#discovery-enabled').attributes('aria-checked')).toBe('true')
    expect(worker('reviews')).toBe('Ollama')
    expect(bar().props('dirty')).toBe(false)
  })

  it('lists what the last search added, and searches again only when saved', async () => {
    const list = { listId: 'web:1', title: 'example.com: Best Books', url: 'https://www.example.com/best', books: ['A', 'B'] }
    mocks.status.mockResolvedValue({ running: false, nextRunAt: null, last: { startedAt: new Date().toISOString(), lists: [list] } })
    mocks.run.mockResolvedValue({ started: true })
    const { wrapper } = await open()
    expect(wrapper.get('[data-testid="discover-ai-found"]').text()).toMatch(/^Best Books\s*example\.com\s*2 books$/)
    const run = wrapper.get('[data-testid="discover-ai-run"]')
    await run.trigger('click')
    await flushPromises()
    expect(mocks.run).toHaveBeenCalledOnce()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    expect(run.attributes('disabled')).toBeDefined()
  })

  it.each([
    [true, 'Save your changes first.'],
    [false, 'Turn this on and save first.'],
  ])('says why it cannot search yet (on: %s)', async (enabled, reason) => {
    mocks.settings.mockResolvedValue({ ...WEB, enabled })
    const { wrapper } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    expect(wrapper.get('[data-testid="discover-ai-run"]').attributes('title')).toBe(reason)
  })

  it('offers a retry for the part that did not load', async () => {
    mocks.settings.mockRejectedValueOnce(new Error(''))
    const { wrapper } = await open()
    expect(wrapper.find('#discovery-audible').exists()).toBe(true)
    expect(wrapper.find('#discover-ai-search').exists()).toBe(false)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#discover-ai-search').exists()).toBe(true)
  })

  it('hides the web and AI settings from a metadata manager, and everything from a reader', async () => {
    mocks.can.mockImplementation((permission) => permission === Permission.ManageMetadataConfig)
    const manager = await open()
    expect(manager.wrapper.find('#discovery-audible').exists()).toBe(true)
    expect(manager.wrapper.find('[data-testid="discover-web-lists"]').exists()).toBe(false)
    expect(mocks.settings).not.toHaveBeenCalled()
    mocks.api.mockClear()
    mocks.can.mockReturnValue(false)
    const reader = await open()
    expect(reader.wrapper.find('form').exists()).toBe(false)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('asks before leaving with unsaved changes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: DiscoverySettingsPage },
        { path: '/other', component: { render: () => null } },
      ],
    })
    await router.push('/')
    const wrapper = mount(RouterView, { global: { plugins: [router], stubs: { RouterLink: RouterLinkStub } } })
    await flushPromises()
    await wrapper.get('#discovery-dashboard').trigger('click')
    await router.push('/other')
    expect(confirm).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.path).toBe('/')
    confirm.mockRestore()
  })
})
