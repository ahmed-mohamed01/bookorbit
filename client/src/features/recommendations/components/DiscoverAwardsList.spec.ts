import { mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DiscoverAwardMention } from '@bookorbit/types'
import DiscoverAwardsList from './DiscoverAwardsList.vue'

const witchKing: DiscoverAwardMention[] = [
  { awardId: 'nebula', title: 'Nebula Award', category: 'Novel', year: 2024, result: 'nominee' },
  { awardId: 'locus_fantasy', title: 'Locus Award: Fantasy', category: 'Fantasy Novel', year: 2024, result: 'winner' },
  { awardId: 'hugo', title: 'Hugo Award', category: 'Best Novel', year: 2025, result: 'winner' },
]

function mountList(awards: DiscoverAwardMention[]) {
  return mount(DiscoverAwardsList, { props: { awards }, global: { stubs: { RouterLink: RouterLinkStub } } })
}

describe('DiscoverAwardsList', () => {
  beforeEach(() => localStorage.clear())

  it('shows wins first, newest first, each a line that says its result and opens its award page', () => {
    const wrapper = mountList(witchKing)
    const entries = wrapper.findAll('[data-award-entry]')
    expect(entries.map((entry) => entry.get('[data-award-detail]').text())).toEqual([
      'Winner · 2025 · Best Novel',
      'Winner · 2024 · Fantasy Novel',
      'Nominee · 2024 · Novel',
    ])
    expect(entries.map((entry) => entry.get('[data-award-medal]').attributes('data-award-medal'))).toEqual(['gold', 'gold', 'silver'])
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links[0]!.attributes('aria-label')).toBe('Hugo Award · 2025 · Winner · Best Novel')
    expect(links[1]!.attributes('aria-label')).toBe('Locus Award: Fantasy · 2024 · Winner · Fantasy Novel')
    expect(links[0]!.props('to')).toEqual({ name: 'recommendations-award', params: { awardId: 'hugo-award' }, query: { year: '2025' } })
    expect(links[2]!.props('to')).toEqual({ name: 'recommendations-award', params: { awardId: 'nebula-award' }, query: { year: '2024' } })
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
    expect(wrapper.get('[data-award-detail]').text()).toBe('Winner · 2024')
    wrapper.unmount()
  })

  it('closes to one line that names the top award, and stays closed for the next book', async () => {
    const wrapper = mountList(witchKing)
    const toggle = wrapper.get('[data-award-toggle]')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toBe('Awards')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.text()).toContain('Hugo Award 2025 · +2')
    wrapper.unmount()
    const next = mountList(witchKing)
    expect(next.get('[data-award-toggle]').attributes('aria-expanded')).toBe('false')
    next.unmount()
  })

  it('shows six awards until asked for the rest', async () => {
    const wrapper = mountList(Array.from({ length: 8 }, (_, index) => ({ ...witchKing[0]!, year: 2010 + index })))
    const more = wrapper.get('[data-award-more]')
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(6)
    expect(more.text()).toBe('Show all 8')
    await more.trigger('click')
    expect(wrapper.findAll('[data-award-entry]')).toHaveLength(8)
    expect(more.text()).toBe('Less')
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
