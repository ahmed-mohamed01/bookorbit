import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { DiscoverBrowseSource } from '@bookorbit/types'
import DiscoverBrowseBar from './DiscoverBrowseBar.vue'

const sources: DiscoverBrowseSource[] = ['for_you', 'top_picks', 'npr', 'goodreads', 'guardian', 'awards']

describe('DiscoverBrowseBar', () => {
  it('keeps the library picker on phones, where the saved library still scopes what is owned', async () => {
    const wrapper = mount(DiscoverBrowseBar, {
      attachTo: document.body,
      props: {
        q: '',
        sort: 'newest',
        offered: { sources, awards: [] },
        settings: { sourcesOff: [], awardsOff: [], libraryId: 2, pageSize: 20 },
        libraries: [
          { id: 1, name: 'Fiction' },
          { id: 2, name: 'Audio' },
        ],
        viewMode: 'list',
        coverSize: 120,
        gridGap: 12,
        rowDensity: 'comfortable',
      },
      global: { stubs: { BrowseInlineGroup: { template: '<div><slot /></div>' } } },
    })
    await flushPromises()
    const picker = wrapper.get('button[aria-label="Library"]')
    expect(picker.classes()).not.toContain('hidden')
    expect(picker.element.parentElement?.className).not.toMatch(/(^|\s)hidden(\s|$)/)
    wrapper.unmount()
  })

  it('shows offered tabs in order and emits the pressed source when clicked', async () => {
    const wrapper = mount(DiscoverBrowseBar, {
      attachTo: document.body,
      props: {
        q: '',
        sort: 'newest',
        offered: { sources: [...sources].reverse(), awards: ['hugo', 'nebula'] },
        settings: { sourcesOff: [], awardsOff: ['nebula'], libraryId: null, pageSize: 20 },
        libraries: [],
        viewMode: 'list',
        coverSize: 120,
        gridGap: 12,
        rowDensity: 'comfortable',
      },
      global: { stubs: { BrowseInlineGroup: { template: '<div><slot /></div>' } } },
    })
    await flushPromises()
    expect(wrapper.get('[data-browse-grow]').classes()).toContain('md:max-w-md')
    const tabs = () => wrapper.get('[data-discover-sources]').findAll('button')
    expect(tabs().map((tab) => tab.text())).toEqual(['For you', 'Highly recommended', 'NPR', 'Goodreads', 'Guardian', 'Awards'])
    expect(tabs()[0]?.attributes('aria-pressed')).toBe('true')
    await tabs()[0]?.trigger('click')
    expect(wrapper.emitted('toggleSource')).toEqual([['for_you']])

    // Awards opens a popover of switches, so it is announced as a popup button with its state in the name, not as a toggle.
    const awardsTab = () => tabs().at(-1)!
    expect(awardsTab().attributes('aria-pressed')).toBeUndefined()
    expect(awardsTab().attributes('aria-haspopup')).toBe('dialog')
    expect(awardsTab().attributes('aria-expanded')).toBe('false')
    expect(awardsTab().attributes('aria-label')).toBe('Awards: on')
    expect(awardsTab().classes()).toContain('bg-surface-4')
    await awardsTab().trigger('click')
    await flushPromises()
    const switches = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    expect(switches.map((award) => award.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    switches[1]?.click()
    expect(wrapper.emitted('toggleAward')).toEqual([['nebula']])

    await wrapper.get('button[aria-label="Lists per page"]').trigger('click')
    await flushPromises()
    const pageSizes = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Lists per page"] button')]
    expect(pageSizes.map((size) => size.textContent?.trim())).toEqual(['10', '20', '50'])
    expect(pageSizes[1]?.getAttribute('aria-pressed')).toBe('true')
    pageSizes[2]?.click()
    expect(wrapper.emitted('pageSize')).toEqual([[50]])

    await wrapper.setProps({ offered: { sources: sources.filter((source) => source !== 'guardian'), awards: ['hugo'] } })
    expect(tabs().map((tab) => tab.text())).toEqual(['For you', 'Highly recommended', 'NPR', 'Goodreads', 'Awards'])
    await wrapper.setProps({ settings: { sourcesOff: ['awards'], awardsOff: [], libraryId: null, pageSize: 20 } })
    expect(awardsTab().attributes('aria-label')).toBe('Awards: off')
    expect(awardsTab().classes()).not.toContain('bg-surface-4')
    wrapper.unmount()
  })
})
