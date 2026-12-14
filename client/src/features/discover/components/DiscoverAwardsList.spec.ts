import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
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
  it('lists wins first, newest first, each with its medal and award page', () => {
    const wrapper = mountList(witchKing)
    const entries = wrapper.findAll('[data-award-entry]')
    expect(entries.map((entry) => entry.get('[data-award-name]').text())).toEqual(['Hugo Award', 'Locus Award: Fantasy', 'Nebula Award'])
    expect(entries.map((entry) => entry.get('[data-award-medal]').attributes('data-award-medal'))).toEqual(['gold', 'gold', 'silver'])
    expect(entries[0]!.get('[data-award-detail]').text().replace(/\s+/g, ' ')).toBe('2025 · Winner · Best Novel')
    expect(entries[2]!.get('[data-award-detail]').text().replace(/\s+/g, ' ')).toBe('2024 · Nominee · Novel')
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links[0]!.props('to')).toEqual({ name: 'discover-award', params: { awardId: 'hugo-award' }, query: { year: '2025' } })
    expect(links[2]!.props('to')).toEqual({ name: 'discover-award', params: { awardId: 'nebula-award' }, query: { year: '2024' } })
    wrapper.unmount()
  })

  it('has no box, border or arrow', () => {
    const wrapper = mountList(witchKing)
    const link = wrapper.findComponent(RouterLinkStub)
    for (const element of [link, ...link.findAll('*')]) expect(element.classes().filter((name) => name.startsWith('border'))).toEqual([])
    expect(wrapper.html()).not.toContain('chevron')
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

  it('reads the detail line as spaced words, with only Winner set apart', () => {
    const wrapper = mountList(witchKing)
    const [winner, , nominee] = wrapper.findAll('[data-award-detail]')
    expect(winner!.element.textContent).toBe('2025 · Winner · Best Novel')
    expect(nominee!.element.textContent).toBe('2024 · Nominee · Novel')
    expect(winner!.find('[aria-hidden]').exists()).toBe(false)
    expect(winner!.findAll('span').map((span) => span.text())).toEqual(['Winner'])
    expect(nominee!.findAll('span')).toHaveLength(0)
    wrapper.unmount()
  })

  it('leaves a category out when there is none', () => {
    const wrapper = mountList([{ ...witchKing[1]!, category: null }])
    expect(wrapper.get('[data-award-detail]').text().replace(/\s+/g, ' ')).toBe('2024 · Winner')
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
