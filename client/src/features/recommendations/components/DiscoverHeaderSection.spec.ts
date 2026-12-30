import type { DiscoverLatestCard } from '@bookorbit/types'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pick } from '../__tests__/fixtures'
import { cardRow } from '../lib/discover-rows'
import DiscoverHeaderSection from './DiscoverHeaderSection.vue'
import DiscoverIndexRow from './DiscoverIndexRow.vue'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverRequestButton from './DiscoverRequestButton.vue'

const metrics = vi.hoisted(() => ({ width: 600, scroll: 0 }))
vi.mock('@vueuse/core', async (original) => ({
  ...(await original<object>()),
  useElementSize: () => ({ width: ref(metrics.width), height: ref(48) }),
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

  it('gives grid rows the 5:6 cover slot and keeps list rows square', () => {
    const preview = row(3, 'grid')
    expect(preview.findAllComponents(DiscoverCard).map((card) => card.props('shape'))).toEqual(['row', 'row', 'row'])
    preview.unmount()

    const full = row(3, 'grid', true)
    expect(full.findAllComponents(DiscoverCard).map((card) => card.props('shape'))).toEqual(['row', 'row', 'row'])
    full.unmount()

    const list = row(3, 'list')
    expect(list.findAllComponents(DiscoverIndexRow).map((card) => card.props('square'))).toEqual([true, true, true])
    list.unmount()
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

  it('offers Show all for article-only entries when every matched book fits', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(520)
    const wrapper = row(8)
    const card = {
      id: 'list:web:progression',
      kind: 'list',
      source: 'web',
      sourceName: 'Example',
      title: '9 Best Progression Fantasy Books',
      total: 8,
      matched: 2,
      inLibrary: 0,
      covers: [],
      dated: 'published',
      datedAt: new Date().toISOString(),
      books: wrapper.props('row').items,
    } satisfies DiscoverLatestCard
    await wrapper.setProps({ row: cardRow({ ...card, articleTotal: 9 }) })
    await flushPromises()
    expect(wrapper.findAllComponents(DiscoverCard)).toHaveLength(8)
    expect(wrapper.get('[data-discover-show-all]').text()).toBe('Show all 9')

    await wrapper.setProps({ row: cardRow(card) })
    expect(wrapper.find('[data-discover-show-all]').exists()).toBe(false)
    width.mockReturnValue(900)
    await wrapper.setProps({ row: cardRow({ ...card, books: [...card.books] }) })
    await flushPromises()
    expect(wrapper.get('[data-discover-show-all]').text()).toBe('Show all 8')
    wrapper.unmount()
  })

  it.each(['grid', 'list'] as const)('shows article-only titles in place in %s view and reports a short article count', async (view) => {
    const wrapper = row(2, view, true)
    const [one, two] = wrapper.props('row').items
    const entry = { position: 1, title: 'Platform Decay', author: 'Martha Wells', series: 'Murderbot' }
    const entries = [{ position: 0, workKey: one.workKey }, entry, { position: 2, workKey: two.workKey }]
    await wrapper.setProps({ articleBooks: { entries, shown: 3, named: 10 } })
    const book = wrapper.get('[data-discover-article-book]')
    expect(book.text()).toContain('Platform Decay')
    expect(book.text()).toContain('Martha Wells')
    expect(book.find('[data-discover-cover-slot]').exists()).toBe(true)
    expect(book.find('a, button, img').exists()).toBe(false)
    expect(book.element.previousElementSibling).toBeTruthy()
    expect(book.element.nextElementSibling).toBeTruthy()
    expect(wrapper.get('[data-discover-article-count]').text()).toBe('3 of 10 books')
    await wrapper.setProps({ articleBooks: { entries, shown: 3, named: 3 }, canRequest: true })
    expect(wrapper.find('[data-discover-article-count]').exists()).toBe(false)
    const action = book.getComponent(DiscoverRequestButton)
    expect(action.classes()).toContain(view === 'grid' ? 'w-full' : 'w-[clamp(4.5rem,24vw,7rem)]')
    expect(action.attributes('aria-label')).toBe('Request Platform Decay, ebook and audiobook')
    expect(action.find('.lucide-wand-sparkles').exists()).toBe(true)
    await action.trigger('click')
    expect(wrapper.emitted('requestArticleBook')).toEqual([[entry]])

    await wrapper.setProps({ busy: true, pending: one.workKey })
    expect(action.attributes('disabled')).toBeDefined()
    expect(action.find('.lucide-wand-sparkles').exists()).toBe(true)
    await wrapper.setProps({ pending: JSON.stringify([entry.title, entry.author]) })
    expect(action.attributes('disabled')).toBeDefined()
    expect(action.find('.lucide-loader-circle').exists()).toBe(true)

    await wrapper.setProps({
      articleBooks: { entries, shown: 3, named: null },
      articleBookRequested: () => true,
      busy: false,
      pending: null,
    })
    expect(wrapper.find('[data-discover-article-count]').exists()).toBe(false)
    expect(action.text()).toBe('Requested')
    expect(action.attributes('aria-label')).toBe('Platform Decay requested')
    expect(action.attributes('disabled')).toBeDefined()
    expect(action.find('.lucide-clock').exists()).toBe(true)
    wrapper.unmount()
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
    expect(wrapper.get('span.font-semibold').text()).toBe('· 2 match your taste')
    await wrapper.setProps({ row: { ...wrapper.props('row'), personal: true } })
    expect(wrapper.text()).not.toContain('shown first')
    wrapper.unmount()
  })
})
