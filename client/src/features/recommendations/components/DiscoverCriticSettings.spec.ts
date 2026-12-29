import { flushPromises, mount } from '@vue/test-utils'
import type { DiscoverCriticSettings as Settings } from '@bookorbit/types'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<Settings>>(),
  save: vi.fn<(site: 'kirkus' | 'bookmarks', enabled: boolean) => Promise<Settings>>(),
  toastError: vi.fn<(message: string) => void>(),
}))
vi.mock('../api/critic-sites', () => ({ fetchCriticSettings: mocks.load, saveCriticSite: mocks.save }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))

import DiscoverCriticSettings from './DiscoverCriticSettings.vue'

const SAVED: Settings = { kirkus: false, bookmarks: true, offReason: {}, searchReady: true }
const BLOCKED = 'Turned off: the site refused BookOrbit'
const FAILING = 'Turned off: the site gave no page BookOrbit could read, three days in a row'

async function open(settings: Partial<Settings> = {}) {
  mocks.load.mockResolvedValue({ ...SAVED, ...settings })
  const wrapper = mount(DiscoverCriticSettings)
  await flushPromises()
  const on = (site: string) => wrapper.get(`#discover-critic-${site}`).attributes('aria-checked') === 'true'
  return { wrapper, on }
}

describe('DiscoverCriticSettings', () => {
  beforeEach(() => vi.resetAllMocks())

  it('shows both sites with their switches and what turning one on does', async () => {
    const { wrapper, on } = await open()
    expect(wrapper.text()).toContain('Kirkus Reviews')
    expect(wrapper.text()).toContain('Book Marks')
    expect(wrapper.text()).toContain('at most 30 pages a day')
    expect([on('kirkus'), on('bookmarks')]).toEqual([false, true])
    expect(wrapper.text()).not.toContain(BLOCKED)
    expect(wrapper.find('[data-testid="discover-critic-search"]').exists()).toBe(false)
  })

  it('saves a switch at once and shows what the server answers', async () => {
    const { wrapper, on } = await open({ offReason: { kirkus: 'blocked' } })
    expect(wrapper.text()).toContain(BLOCKED)
    mocks.save.mockResolvedValue({ ...SAVED, kirkus: true })
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    expect(on('kirkus')).toBe(true)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('kirkus', true)
    expect(on('kirkus')).toBe(true)
    expect(wrapper.text()).not.toContain(BLOCKED)
  })

  it('puts the switch back and says so when saving fails', async () => {
    const { wrapper, on } = await open({ offReason: { kirkus: 'blocked' } })
    mocks.save.mockRejectedValue(new Error('down'))
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await flushPromises()
    expect(on('kirkus')).toBe(false)
    expect(wrapper.text()).toContain(BLOCKED)
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('Could not save the critic review settings')
  })

  it('disables only the switch being saved, keeps its focus, and saves a second change after the first', async () => {
    mocks.load.mockResolvedValue({ ...SAVED, bookmarks: false })
    const wrapper = mount(DiscoverCriticSettings, { attachTo: document.body })
    onTestFinished(() => wrapper.unmount())
    await flushPromises()
    const answers: ((settings: Settings) => void)[] = []
    mocks.save.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const site = (name: string) => wrapper.get<HTMLButtonElement>(`#discover-critic-${name}`)
    const state = () => ['kirkus', 'bookmarks'].map((name) => [site(name).attributes('aria-checked'), site(name).attributes('aria-disabled')])

    site('kirkus').element.focus()
    await site('kirkus').trigger('click')
    expect(site('kirkus').element.disabled).toBe(false)
    expect(document.activeElement).toBe(site('kirkus').element)
    expect(state()).toEqual([
      ['true', 'true'],
      ['false', undefined],
    ])
    await site('kirkus').trigger('click')
    await site('bookmarks').trigger('click')
    expect(state()).toEqual([
      ['true', 'true'],
      ['true', 'true'],
    ])
    expect(mocks.save).toHaveBeenCalledOnce()

    answers[0]!({ ...SAVED, kirkus: true, bookmarks: false })
    await flushPromises()
    expect(state()).toEqual([
      ['true', undefined],
      ['true', 'true'],
    ])
    expect(mocks.save).toHaveBeenLastCalledWith('bookmarks', true)

    answers[1]!({ ...SAVED, kirkus: true, bookmarks: true })
    await flushPromises()
    expect(state()).toEqual([
      ['true', undefined],
      ['true', undefined],
    ])
    expect(mocks.save).toHaveBeenCalledTimes(2)
  })

  it('puts back only the switch whose save failed', async () => {
    const { wrapper, on } = await open({ bookmarks: false })
    mocks.save.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ ...SAVED, bookmarks: true })
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper.get('#discover-critic-bookmarks').trigger('click')
    await flushPromises()
    expect([on('kirkus'), on('bookmarks')]).toEqual([false, true])
    expect(mocks.toastError).toHaveBeenCalledOnce()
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

  it('loads again when asked, after a switch that is still saving', async () => {
    const { wrapper, on } = await open({ searchReady: false })
    let answer!: (settings: Settings) => void
    mocks.save.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    mocks.load.mockClear().mockResolvedValue({ ...SAVED, kirkus: true })
    void wrapper.vm.load()
    await flushPromises()
    expect(mocks.load).not.toHaveBeenCalled()
    expect(on('kirkus')).toBe(true)
    answer({ ...SAVED, kirkus: true, searchReady: false })
    await flushPromises()
    expect(mocks.load).toHaveBeenCalledOnce()
    expect(on('kirkus')).toBe(true)
    expect(wrapper.find('[data-testid="discover-critic-search"]').exists()).toBe(false)
  })

  it('does not let an older load undo a switch pressed meanwhile', async () => {
    const { wrapper, on } = await open()
    let loaded!: (settings: Settings) => void
    mocks.load.mockReturnValueOnce(new Promise((resolve) => (loaded = resolve))).mockResolvedValue({ ...SAVED, kirkus: true })
    void wrapper.vm.load()
    mocks.save.mockResolvedValue({ ...SAVED, kirkus: true })
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    loaded(SAVED)
    await flushPromises()
    expect(on('kirkus')).toBe(true)
  })

  it('says a search server is needed, and where to set it', async () => {
    const { wrapper } = await open({ searchReady: false })
    expect(wrapper.get('[data-testid="discover-critic-search"]').text()).toMatch(/search server.*above/)
  })

  it('offers a retry when the settings do not load', async () => {
    mocks.load.mockRejectedValueOnce(new Error('down'))
    const wrapper = mount(DiscoverCriticSettings)
    await flushPromises()
    expect(wrapper.find('[role="switch"]').exists()).toBe(false)
    mocks.load.mockResolvedValue(SAVED)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[role="switch"]')).toHaveLength(2)
  })
})
