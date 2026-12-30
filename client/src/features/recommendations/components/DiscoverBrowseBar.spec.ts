import { mount, RouterLinkStub } from '@vue/test-utils'
import { h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import DiscoverBrowseBar from './DiscoverBrowseBar.vue'
import DiscoverViewSwitch from './DiscoverViewSwitch.vue'
import { defaultBrowseSettings, offered } from '../__tests__/fixtures'

describe('Discover toolbar', () => {
  it('uses the same shell when filters and search wording change', async () => {
    const wrapper = mount(DiscoverBrowseBar, {
      props: {
        q: '',
        placeholder: 'Search books or authors',
        offered,
        settings: defaultBrowseSettings,
        viewMode: 'grid',
        libraries: [
          { id: 1, name: 'Books' },
          { id: 2, name: 'Audio' },
        ],
      },
      slots: {
        tabs: () => h(DiscoverViewSwitch, { view: 'for_you' }),
        filters: '<button type="button">All</button>',
        more: '<button type="button">More</button>',
      },
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    const shell = wrapper.get('[data-discover-shell]').element
    const bar = shell.lastElementChild
    expect(wrapper.get('[role="tablist"]').classes()).toContain('border-b')
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search books or authors')
    await wrapper.setProps({ placeholder: 'Search saved books and lists' })
    expect(wrapper.get('[data-discover-shell]').element).toBe(shell)
    expect(shell.lastElementChild).toBe(bar)
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search saved books and lists')
    expect(wrapper.find('[aria-label="Sources"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Library"]').exists()).toBe(true)
    wrapper.unmount()
  })
  it('folds the title row into the bar when its scroll container scrolls, and opens it again at the top', async () => {
    const el = document.createElement('div')
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 0 })
    Object.defineProperty(el, 'scrollHeight', { value: 2000 })
    Object.defineProperty(el, 'clientHeight', { value: 500 })
    const wrapper = mount(DiscoverBrowseBar, {
      props: { q: '', placeholder: 'Search books or authors', viewMode: 'grid', libraries: [], scrollContainer: el },
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    const shell = wrapper.get('[data-discover-shell]').element
    const titleRow = wrapper.get('[data-testid="page-title-row"]').element
    expect(titleRow.closest('[inert]')).toBeNull()
    expect(shell.lastElementChild?.textContent).not.toContain('Discover')

    el.scrollTop = 65
    el.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(titleRow.closest('[inert]')).not.toBeNull()
    expect(shell.lastElementChild?.textContent).toContain('Discover')

    el.scrollTop = 0
    el.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(titleRow.closest('[inert]')).toBeNull()
    expect(shell.lastElementChild?.textContent).not.toContain('Discover')
    wrapper.unmount()
  })
})
