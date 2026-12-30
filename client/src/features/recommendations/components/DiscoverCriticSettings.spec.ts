import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import type { DiscoverCriticSettings as Settings } from '@bookorbit/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { REVIEW_FETCHING_FIXTURE } from './review-fetching.fixture'

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<Settings>>(),
  save: vi.fn<(site: 'kirkus' | 'bookmarks', enabled: boolean) => Promise<Settings>>(),
  toastError: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  permissions: new Set<string>(),
}))
vi.mock('../api/review-fetching', () => ({ fetchReviewFetching: async () => REVIEW_FETCHING_FIXTURE }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => mocks.permissions.has(permission) }),
}))
vi.mock('../api/critic-sites', () => ({ fetchCriticSettings: mocks.load, saveCriticSite: mocks.save }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), onBeforeRouteLeave: vi.fn<() => void>() }))
// The taste ranking shares the page; its own specs cover it.
vi.mock('../api/tastes', () => ({
  fetchTasteRanking: async () => ({ enabled: false, connectionId: null, model: null }),
  saveTasteRanking: vi.fn<() => void>(),
}))
vi.mock('@/features/ai/api/ai.api', () => ({ listConnections: async () => [], listModels: vi.fn<() => void>() }))

import DiscoveryEngineSettings from '../settings/DiscoveryEngineSettings.vue'

const SAVED: Settings = { kirkus: false, bookmarks: true, offReason: {}, searchReady: true }
const BLOCKED = 'Turned off: the site refused BookOrbit'
const FAILING = 'Turned off: the site gave no page BookOrbit could read, three days in a row'

async function open(settings: Partial<Settings> = {}) {
  mocks.load.mockResolvedValue({ ...SAVED, ...settings })
  const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  const on = (site: string) => wrapper.get(`#discover-critic-${site}`).attributes('aria-checked') === 'true'
  const save = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  return { wrapper, on, save }
}

describe('DiscoverCriticSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.permissions.clear()
    mocks.permissions.add('manage_app_settings')
  })

  it('shows both sites with their switches and what turning one on does', async () => {
    const { wrapper, on } = await open()
    expect(wrapper.text()).toContain('Kirkus Reviews')
    expect(wrapper.text()).toContain('Book Marks')
    expect(wrapper.text()).toContain('at most 30 pages a day')
    expect([on('kirkus'), on('bookmarks')]).toEqual([false, true])
    expect(wrapper.text()).not.toContain(BLOCKED)
    expect(wrapper.find('[data-testid="discover-critic-search"]').exists()).toBe(false)
  })

  it('saves only with the save bar, and shows what the server answers', async () => {
    const { wrapper, on, save } = await open({ offReason: { kirkus: 'blocked' } })
    expect(wrapper.text()).toContain(BLOCKED)
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await flushPromises()
    expect(on('kirkus')).toBe(true)
    expect(mocks.save).not.toHaveBeenCalled()

    mocks.save.mockResolvedValue({ ...SAVED, kirkus: false, offReason: { kirkus: 'failing' } })
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('kirkus', true)
    expect(on('kirkus')).toBe(true)
    expect(wrapper.text()).not.toContain(BLOCKED)
  })

  it('takes the switches and off reasons from the answer', async () => {
    const { wrapper, on, save } = await open()
    mocks.save.mockResolvedValue({ ...SAVED, kirkus: true, bookmarks: false, offReason: { bookmarks: 'blocked' } })
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()
    expect([on('kirkus'), on('bookmarks')]).toEqual([true, false])
    expect(wrapper.text()).toContain(BLOCKED)
    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith('Settings saved.')
  })

  it('saves the second site after the first, and keeps only the edit that failed', async () => {
    const { wrapper, on, save } = await open({ bookmarks: false })
    let fail!: (error: Error) => void
    mocks.save.mockReturnValueOnce(new Promise((_, reject) => (fail = reject))).mockResolvedValue({ ...SAVED, bookmarks: true })
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper.get('#discover-critic-bookmarks').trigger('click')
    await save()
    expect(mocks.save).toHaveBeenCalledOnce()
    fail(new Error('down'))
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith('bookmarks', true)
    expect([on('kirkus'), on('bookmarks')]).toEqual([true, true])
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('Could not save the critic review settings')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    mocks.save.mockClear().mockResolvedValue({ ...SAVED, kirkus: true, bookmarks: true })
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('kirkus', true)
  })

  it.each([
    ['blocked', BLOCKED],
    ['failing', FAILING],
  ] as const)('describes a switch turned off as %s by the reason first, then the help', async (reason, text) => {
    const { wrapper } = await open({ offReason: { kirkus: reason } })
    const described = (site: string) =>
      wrapper
        .get(`#discover-critic-${site}`)
        .attributes('aria-describedby')!
        .split(' ')
        .map((id) => wrapper.get(`#${id}`).text())
    expect(described('kirkus')).toEqual([text, expect.stringContaining('at most 30 pages a day')])
    expect(described('bookmarks')).toEqual([expect.stringContaining('at most 30 pages a day')])
  })

  it('says a search server is needed, and links to where it is set', async () => {
    mocks.permissions.add('manage_metadata_config')
    const { wrapper } = await open({ searchReady: false })
    expect(wrapper.get('[data-testid="discover-critic-search"]').text()).toContain('Settings > Library > Discovery')
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'settings-discovery' })
  })

  it('only names that page for an admin who may not open it', async () => {
    const { wrapper } = await open({ searchReady: false })
    expect(wrapper.get('[data-testid="discover-critic-search"]').text()).toContain('Settings > Library > Discovery')
    expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(false)
  })

  it('offers a retry when the settings do not load', async () => {
    mocks.load.mockRejectedValueOnce(new Error('down'))
    const wrapper = mount(DiscoveryEngineSettings)
    await flushPromises()
    expect(wrapper.find('#discover-critic-kirkus').exists()).toBe(false)
    mocks.load.mockResolvedValue(SAVED)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[id^="discover-critic-"][role="switch"]')).toHaveLength(2)
  })
})
