import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { DiscoverAwardMention } from '@bookorbit/types'
import DiscoverAwardsList from './DiscoverAwardsList.vue'

const resized = vi.hoisted(() => ({ callback: null as null | ((entries: { contentRect: { width: number } }[]) => void) }))
vi.mock('@vueuse/core', async (original) => ({
  ...(await original<typeof import('@vueuse/core')>()),
  useResizeObserver: (_target: unknown, callback: typeof resized.callback) => {
    resized.callback = callback
  },
}))

const witchKing: DiscoverAwardMention[] = [
  { awardId: 'nebula', title: 'Nebula Award', category: 'Novel', year: 2024, result: 'nominee' },
  { awardId: 'locus_fantasy', title: 'Locus Award: Fantasy', category: 'Fantasy Novel', year: 2024, result: 'winner' },
  { awardId: 'hugo', title: 'Hugo Award', category: 'Best Novel', year: 2025, result: 'winner' },
]

function mountList(awards: DiscoverAwardMention[]) {
  return mount(DiscoverAwardsList, { props: { awards }, global: { stubs: { RouterLink: RouterLinkStub } } })
}

describe('DiscoverAwardsList', () => {
  it('shows wins first, newest first, each a medal that says its result and opens its award page', () => {
    const wrapper = mountList(witchKing)
    const entries = wrapper.findAll('[data-award-entry]')
    const texts = (part: string) => entries.map((entry) => entry.get(`[data-award-${part}]`).text())
    expect(texts('name')).toEqual(['Hugo', 'Locus', 'Nebula'])
    expect(texts('result')).toEqual(['Winner', 'Winner', 'Nominee'])
    expect(texts('when')).toEqual(['2025', '2024', '2024'])
    expect(texts('category')).toEqual(['Best Novel', 'Fantasy Novel', 'Novel'])
    expect(entries.map((entry) => entry.get('[data-award-medal]').attributes('data-award-medal'))).toEqual(['gold', 'gold', 'silver'])
    expect(entries.map((entry) => entry.findAll(`svg[aria-hidden="true"]`).length)).toEqual([1, 1, 1])
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links[0]!.attributes('aria-label')).toBe('Hugo Award · 2025 · Winner · Best Novel')
    expect(links[1]!.attributes('aria-label')).toBe('Locus Award: Fantasy · 2024 · Winner · Fantasy Novel')
    expect(links[0]!.props('to')).toEqual({ name: 'discover-award', params: { awardId: 'hugo-award' }, query: { year: '2025' } })
    expect(links[2]!.props('to')).toEqual({ name: 'discover-award', params: { awardId: 'nebula-award' }, query: { year: '2024' } })
    wrapper.unmount()
  })

  it("draws each award's own icon, the same for a win and a nomination", () => {
    const wrapper = mountList([{ ...witchKing[0]!, result: 'winner' }, witchKing[0]!, { ...witchKing[2]!, result: 'nominee', year: 2000 }])
    const [won, nominated, other] = wrapper.findAll('[data-award-entry] svg path').map((path) => path.attributes('d'))
    expect(nominated).toBe(won)
    expect(other).not.toBe(won)
    wrapper.unmount()
  })

  it('gives a lone award its full name', () => {
    const wrapper = mountList([{ awardId: 'locus_fantasy', title: 'Locus Award: Fantasy', category: null, year: 2024, result: 'winner' }])
    expect(wrapper.get('[data-award-name]').text()).toBe('Locus Award: Fantasy')
    expect(wrapper.find('[data-award-category]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows one row of awards, five until measured, until asked for the rest', async () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ ...witchKing[0]!, year: 2010 + index }))
    const wrapper = mountList(many)
    const toggle = wrapper.get('button')
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(5)
    expect(toggle.text()).toBe('Show all 8')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find(`#${toggle.attributes('aria-controls')}`).element.tagName).toBe('UL')
    await toggle.trigger('click')
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(8)
    expect(toggle.text()).toBe('Less')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    await toggle.trigger('click')
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(5)
    wrapper.unmount()
  })

  it.each([
    { width: 300, shown: 2 },
    { width: 311, shown: 3 },
    { width: 520, shown: 5 },
    { width: 620, shown: 6 },
    { width: 50, shown: 1 },
  ])('fits $shown awards on one row $width pixels wide', async ({ width, shown }) => {
    const wrapper = mountList(Array.from({ length: 8 }, (_, index) => ({ ...witchKing[0]!, year: 2010 + index })))
    resized.callback!([{ contentRect: { width } }])
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(shown)
    wrapper.unmount()
  })

  it('has no toggle when every award fits on the row', async () => {
    const wrapper = mountList(Array.from({ length: 6 }, (_, index) => ({ ...witchKing[0]!, year: 2010 + index })))
    resized.callback!([{ contentRect: { width: 620 } }])
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(6)
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each<{ awards: DiscoverAwardMention[]; text: string }>([
    { awards: witchKing, text: '2 wins · 1 nomination' },
    { awards: witchKing.slice(1, 2), text: '1 win' },
    { awards: witchKing.slice(0, 1), text: '1 nomination' },
    { awards: [witchKing[0]!, { ...witchKing[0]!, year: 2023 }], text: '2 nominations' },
  ])('heads the list with the tally ($text)', ({ awards, text }) => {
    const wrapper = mountList(awards)
    expect(wrapper.get('h3').text()).toBe('Awards')
    expect(wrapper.get('[data-award-tally]').text()).toBe(text)
    wrapper.unmount()
  })

  it('tells the page a plain click opened an award, not a new tab', async () => {
    const wrapper = mountList(witchKing)
    const link = wrapper.findComponent(RouterLinkStub)
    await link.trigger('click', { button: 0 })
    await link.trigger('click', { button: 0, metaKey: true })
    expect(wrapper.emitted('awardLink')).toHaveLength(1)
    wrapper.unmount()
  })

  it('renders nothing without awards', () => {
    const wrapper = mountList([])
    expect(wrapper.find('section').exists()).toBe(false)
    wrapper.unmount()
  })
})
