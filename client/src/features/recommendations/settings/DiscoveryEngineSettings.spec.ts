import { flushPromises, mount } from '@vue/test-utils'
import type { DiscoverCriticSettings, DiscoverTasteRanking } from '@bookorbit/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { REVIEW_FETCHING_FIXTURE } from '../components/review-fetching.fixture'

const mocks = vi.hoisted(() => ({
  fetchTaste: vi.fn<() => Promise<DiscoverTasteRanking>>(),
  saveTaste: vi.fn<(settings: DiscoverTasteRanking) => Promise<DiscoverTasteRanking>>(),
  fetchCritics: vi.fn<() => Promise<DiscoverCriticSettings>>(),
  saveCritic: vi.fn<(site: string, enabled: boolean) => Promise<DiscoverCriticSettings>>(),
  toastError: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  leave: vi.fn<(guard: () => boolean) => void>(),
}))
vi.mock('../api/review-fetching', () => ({ fetchReviewFetching: async () => REVIEW_FETCHING_FIXTURE }))
vi.mock('../api/tastes', () => ({ fetchTasteRanking: mocks.fetchTaste, saveTasteRanking: mocks.saveTaste }))
vi.mock('../api/critic-sites', () => ({ fetchCriticSettings: mocks.fetchCritics, saveCriticSite: mocks.saveCritic }))
vi.mock('@/features/ai/api/ai.api', () => ({ listConnections: async () => [], listModels: async () => ({ listed: false, models: [] }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), onBeforeRouteLeave: mocks.leave }))

import DiscoveryEngineSettings from './DiscoveryEngineSettings.vue'

const TASTE: DiscoverTasteRanking = { enabled: true, connectionId: 7, model: 'matcher' }
const CRITICS: DiscoverCriticSettings = { kirkus: false, bookmarks: false, offReason: {}, searchReady: true }

async function open() {
  const wrapper = mount(DiscoveryEngineSettings)
  await flushPromises()
  const checked = (id: string) => wrapper.get(`#${id}`).attributes('aria-checked') === 'true'
  const save = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  const editBoth = async () => {
    await wrapper.get('#discover-taste-ranking').trigger('click')
    await wrapper.get('#discover-critic-kirkus').trigger('click')
  }
  return { wrapper, checked, save, editBoth }
}

describe('DiscoveryEngineSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.fetchTaste.mockResolvedValue(TASTE)
    mocks.fetchCritics.mockResolvedValue(CRITICS)
    mocks.saveTaste.mockImplementation(async (settings) => settings)
    mocks.saveCritic.mockResolvedValue({ ...CRITICS, kirkus: true })
  })

  it('shows the ranking, critic reviews and reader reviews in one form', async () => {
    const { wrapper } = await open()
    expect(wrapper.findAll('form')).toHaveLength(1)
    expect(wrapper.findAll('h3').map((heading) => heading.text())).toEqual(['Taste ranking', 'Critic reviews', 'Reader reviews'])
  })

  it('saves both parts together and sends only what changed', async () => {
    const { wrapper, save, editBoth } = await open()
    await wrapper.get('#discover-critic-bookmarks').trigger('click')
    await wrapper.get('#discover-critic-bookmarks').trigger('click')
    await editBoth()
    await save()
    expect(mocks.saveTaste).toHaveBeenCalledExactlyOnceWith({ ...TASTE, enabled: false })
    expect(mocks.saveCritic).toHaveBeenCalledExactlyOnceWith('kirkus', true)
    expect(mocks.toastSuccess).toHaveBeenCalledOnce()
  })

  it.each([
    ['ranking', () => mocks.saveTaste.mockRejectedValue(new Error('down')), "Could not save Discover's settings"],
    ['critic sites', () => mocks.saveCritic.mockRejectedValue(new Error('down')), 'Could not save the critic review settings'],
  ])('keeps the edits of the %s when its save fails, and saves the other part', async (part, breakIt, message) => {
    const { checked, save, editBoth } = await open()
    breakIt()
    await editBoth()
    await save()
    expect([checked('discover-taste-ranking'), checked('discover-critic-kirkus')]).toEqual([false, true])
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(message)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    mocks.saveTaste.mockClear()
    mocks.saveCritic.mockClear()
    await save()
    expect([mocks.saveTaste.mock.calls.length, mocks.saveCritic.mock.calls.length]).toEqual(part === 'ranking' ? [1, 0] : [0, 1])
  })

  it('discards both parts', async () => {
    const { wrapper, checked, editBoth } = await open()
    await editBoth()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Discard')!
      .trigger('click')
    expect([checked('discover-taste-ranking'), checked('discover-critic-kirkus')]).toEqual([true, false])
  })

  it('asks before leaving with unsaved changes to either part', async () => {
    const { wrapper } = await open()
    const guard = mocks.leave.mock.calls[0]![0]
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(guard()).toBe(true)
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    expect(guard()).toBe(false)
    confirm.mockRestore()
  })

  it('leaves the critic sites usable when the ranking does not load', async () => {
    mocks.fetchTaste.mockRejectedValueOnce(new Error('down'))
    const { wrapper, save } = await open()
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()
    expect(mocks.saveCritic).toHaveBeenCalledExactlyOnceWith('kirkus', true)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#discover-taste-ranking').exists()).toBe(true)
  })

  it('leaves the ranking usable when the critic sites do not load', async () => {
    mocks.fetchCritics.mockRejectedValueOnce(new Error('down'))
    const { wrapper, save } = await open()
    await wrapper.get('#discover-taste-ranking').trigger('click')
    await save()
    expect(mocks.saveTaste).toHaveBeenCalledOnce()
    expect(mocks.saveCritic).not.toHaveBeenCalled()
  })

  it('lets the critic sites be saved while an untouched ranking is incomplete', async () => {
    mocks.fetchTaste.mockResolvedValue({ enabled: true, connectionId: null, model: null })
    const { wrapper, save } = await open()
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()
    expect(mocks.saveCritic).toHaveBeenCalledOnce()
    expect(mocks.saveTaste).not.toHaveBeenCalled()
  })
})
