import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pick } from '../__tests__/fixtures'
import DiscoverHeaderSection from './DiscoverHeaderSection.vue'
import DiscoverIndexRow from './DiscoverIndexRow.vue'
import DiscoverCard from './DiscoverCard.vue'

const metrics = vi.hoisted(() => ({ width: 600, scroll: 0 }))
vi.mock('@vueuse/core', async (original) => ({
  ...(await original<object>()),
  useElementSize: () => ({ width: ref(metrics.width) }),
  useScroll: () => ({
    x: {
      get value() {
        return metrics.scroll
      },
      set value(value: number) {
        metrics.scroll = value
      },
    },
    arrivedState: { left: true, right: false },
    measure: () => undefined,
  }),
}))

function row(total: number, viewMode: 'grid' | 'list' = 'grid', full = false) {
  const items = Array.from({ length: total }, (_, index) => pick(`Book ${index + 1}`))
  return mount(DiscoverHeaderSection, {
    props: {
      row: { id: 'test', title: 'A list', items, total },
      viewMode,
      full,
      rowDensity: 'comfortable',
      to: '/discover/list/test',
      busy: false,
      pending: null,
      canRequest: false,
    },
    global: { stubs: { DiscoverCard: true, DiscoverIndexRow: true, RouterLink: RouterLinkStub } },
  })
}

describe('Discover row', () => {
  afterEach(() => vi.restoreAllMocks())

  it('renders every preview in the rail and only exposes scroll controls and Show all when the rail overflows', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900)
    const overflowing = row(8)
    await flushPromises()
    expect(overflowing.findAllComponents(DiscoverCard)).toHaveLength(8)
    expect(overflowing.get('[data-discover-show-all]').text()).toBe('Show all 8')
    expect(overflowing.get('[aria-label="Previous books"]').attributes('disabled')).toBeDefined()
    await overflowing.get('[aria-label="Next books"]').trigger('click')
    expect(metrics.scroll).toBe(510)
    overflowing.unmount()

    width.mockReturnValue(520)
    const fitting = row(3)
    await flushPromises()
    expect(fitting.find('[aria-label="Next books"]').exists()).toBe(false)
    expect(fitting.find('[data-discover-show-all]').exists()).toBe(false)
    fitting.unmount()
  })

  it('shows six entries in list view and uses the same row for the entire list page', () => {
    const preview = row(8, 'list')
    expect(preview.findAllComponents(DiscoverIndexRow)).toHaveLength(6)
    expect(preview.getComponent(RouterLinkStub).props('to')).toBe('/discover/list/test')
    const full = row(8, 'list', true)
    expect(full.findAllComponents(DiscoverIndexRow)).toHaveLength(8)
    expect(full.find('[data-discover-show-all]').exists()).toBe(false)
    preview.unmount()
    full.unmount()
  })
  it('separates the article link from match metadata and keeps single-column tracks shrinkable', async () => {
    const wrapper = row(8, 'list')
    const card = {
      id: 'list:article',
      kind: 'list',
      source: 'web',
      sourceName: 'Example',
      title: 'Article',
      total: 8,
      matched: 2,
      inLibrary: 0,
      covers: [],
      dated: 'published',
      datedAt: new Date().toISOString(),
      articleUrl: 'https://example.org/article',
    } as const
    await wrapper.setProps({ row: { ...wrapper.props('row'), card: { ...card, covers: [] }, matched: 2 } })
    const link = wrapper.get('a[href="https://example.org/article"]')
    expect(link.element.previousElementSibling?.textContent).toBe('·')
    expect(wrapper.find('.grid-cols-1').exists()).toBe(true)
    await wrapper.setProps({ row: { ...wrapper.props('row'), personal: true } })
    expect(wrapper.text()).not.toContain('shown first')
    wrapper.unmount()
  })
})
