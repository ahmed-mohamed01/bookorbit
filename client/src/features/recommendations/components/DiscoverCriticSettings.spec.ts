import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { DEFAULT_DISCOVERY_CONFIG, type DiscoverCriticSettings as Settings } from '@bookorbit/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { REVIEW_FETCHING_FIXTURE } from './review-fetching.fixture'

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<Settings>>(),
  save: vi.fn<(site: 'kirkus' | 'bookmarks', enabled: boolean) => Promise<Settings>>(),
  toastError: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  permissions: new Set<string>(),
}))
vi.mock('@/lib/api', () => ({
  api: async (path: string) => (path.endsWith('/discover/config') ? Response.json(DEFAULT_DISCOVERY_CONFIG) : new Response(null, { status: 404 })),
  NetworkError: class NetworkError extends Error {},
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
  fetchTasteRankingModels: async () => ({ suggested: null, connections: [] }),
  saveTasteRanking: vi.fn<() => void>(),
}))
vi.mock('../api/web-lists', () => ({
  LOCAL_AI_JOBS: ['reviews', 'lists', 'threads', 'feel'],
  fetchWebListsSettings: async () => ({
    enabled: true,
    searchUrl: null,
    modelUrl: null,
    model: '',
    localJobs: [],
    localTimeoutSeconds: 60,
    collider: false,
  }),
  fetchWebListsStatus: async () => ({ running: false, nextRunAt: null, last: null }),
  saveWebListsSettings: async (settings: object) => settings,
  runWebLists: async () => ({ started: true }),
}))
vi.mock('@/features/ai/api/ai.api', () => ({
  getSettings: async () => ({ features: [{ id: 'discover-opinions', settings: { enabled: true } }] }),
  listConnections: async () => [],
  listModels: vi.fn<() => void>(),
}))

import DiscoveryEngineSettings from '../settings/DiscoveryEngineSettings.vue'

const SAVED: Settings = { kirkus: false, bookmarks: true, offReason: {}, searchReady: true }
const BLOCKED = 'Turned off: the site refused BookOrbit'
const FAILING = 'No page BookOrbit could read since Dec 28, 2026. It is asked once an hour until it works again.'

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
    expect(wrapper.text()).toContain('checks likely review pages')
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

    mocks.save.mockResolvedValue({ ...SAVED, kirkus: false, offReason: { kirkus: 'blocked' } })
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
    ['a site turned off because it refused', { offReason: { kirkus: 'blocked' } }, BLOCKED],
    ['a site that is on and fails', { kirkus: true, failingSince: { kirkus: '2026-12-28T12:00:00.000Z' } }, FAILING],
  ] as const)('describes the switch of %s by that first, then the help', async (_, settings, text) => {
    const { wrapper } = await open(settings)
    const described = (site: string) =>
      wrapper
        .get(`#discover-critic-${site}`)
        .attributes('aria-describedby')!
        .split(' ')
        .map((id) => wrapper.get(`#${id}`).text())
    expect(described('kirkus')).toEqual([text, expect.stringContaining('checks likely review pages')])
    expect(described('bookmarks')).toEqual([expect.stringContaining('checks likely review pages')])
  })

  it('says nothing of a failing site that is off', async () => {
    const { wrapper } = await open({ kirkus: false, failingSince: { kirkus: '2026-12-28T12:00:00.000Z' } })
    expect(wrapper.text()).not.toContain('since Dec')
  })

  it('says the search server is below, without a link to the old page', async () => {
    const { wrapper } = await open({ searchReady: false })
    expect(wrapper.get('[data-testid="discover-critic-search"]').text()).toBe('These need a search server. Set the search server below.')
    expect(wrapper.findAllComponents(RouterLinkStub).map((link) => link.props('to'))).not.toContainEqual({ name: 'settings-discovery' })
  })

  it('offers a retry when the settings do not load', async () => {
    mocks.load.mockRejectedValueOnce(new Error('down'))
    const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } } })
    await flushPromises()
    expect(wrapper.find('#discover-critic-kirkus').exists()).toBe(false)
    mocks.load.mockResolvedValue(SAVED)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[id^="discover-critic-"][role="switch"]')).toHaveLength(2)
  })
})
