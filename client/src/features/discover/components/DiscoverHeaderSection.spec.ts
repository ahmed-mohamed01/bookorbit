import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { DiscoverBrowseHeader } from '@bookorbit/types'
import { pick } from '../__tests__/fixtures'
import DiscoverHeaderSection from './DiscoverHeaderSection.vue'

const width = ref(0)
vi.mock('@vueuse/core', async (original) => ({
  ...(await original<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width }),
}))

const header: DiscoverBrowseHeader = {
  id: 'npr:2026',
  kind: 'list',
  source: 'npr',
  title: 'NPR Books We Love',
  year: 2026,
  total: 38,
  items: Array.from({ length: 8 }, (_, index) => pick(String(index))),
}

describe('DiscoverHeaderSection', () => {
  it('offers all 38 books under the eight preview items and links awards to their archive', async () => {
    const wrapper = mount(DiscoverHeaderSection, {
      props: { header, viewMode: 'list', coverSize: 120, gridGap: 12, rowDensity: 'comfortable', canRequest: false, busy: false, pending: null },
      global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } },
    })
    expect(wrapper.get('h2').classes()).toEqual(expect.arrayContaining(['sticky', '-top-3', 'bg-background']))
    expect(wrapper.findAll('article')).toHaveLength(8)
    expect(wrapper.getComponent(RouterLinkStub).text()).toBe('Show all 38')
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toBe('/discover/list/npr%3A2026')
    await wrapper.setProps({ header: { ...header, kind: 'award', source: 'awards', awardId: 'hugo' } })
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
      name: 'discover-award',
      params: { awardId: 'hugo-award' },
      query: { year: '2026' },
    })
    wrapper.unmount()
  })
  it('names the header total, not the covers that fit, in the header button', async () => {
    width.value = 300
    const wrapper = mount(DiscoverHeaderSection, {
      props: { header, viewMode: 'grid', coverSize: 120, gridGap: 12, rowDensity: 'comfortable', canRequest: false, busy: false, pending: null },
      global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } },
    })
    await nextTick()
    expect(wrapper.findAll('article')).toHaveLength(2)
    expect(wrapper.get('[data-discover-row]').attributes('aria-label')).toBe('NPR Books We Love, 38 books')
    // The button already says the count, so the bare figure beside it is not read out again.
    expect(wrapper.get('[data-discover-total]').attributes('aria-hidden')).toBe('true')
    width.value = 0
    wrapper.unmount()
  })
  it('says under each header where its books come from', async () => {
    const props = {
      header,
      viewMode: 'list',
      coverSize: 120,
      gridGap: 12,
      rowDensity: 'comfortable',
      canRequest: false,
      busy: false,
      pending: null,
    } as const
    const wrapper = mount(DiscoverHeaderSection, { props, global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } } })
    const about = () => wrapper.find('[data-discover-about]')
    expect(about().text()).toBe('From NPR Books We Love 2026: picks by NPR staff and critics')
    expect(about().classes()).toContain('text-muted-foreground')
    expect(about().get('[data-discover-about-text]').classes()).toContain('line-clamp-2')

    await wrapper.setProps({ header: { ...header, id: 'goodreads-choice:2025:fantasy', source: 'goodreads', year: 2025 } })
    expect(about().text()).toBe('From the Goodreads Choice Awards 2025: voted by Goodreads readers')
    await wrapper.setProps({ header: { ...header, id: 'guardian:2025', source: 'guardian' } })
    expect(about().text()).toBe('From The Guardian’s round-ups of the best new science fiction and fantasy')
    await wrapper.setProps({ header: { ...header, id: 'highly_recommended', kind: 'highly_recommended', source: 'top_picks' } })
    expect(about().text()).toBe('Books that three or more of these lists and awards name')

    const personal = { ...header, source: 'for_you', year: null } as const
    await wrapper.setProps({ header: { ...personal, id: 'for_you', kind: 'for_you', title: 'For you', sources: ['audible', 'goodreads'] } })
    expect(about().text()).toBe('From what Audible listeners and Goodreads readers who liked your books also enjoyed')
    await wrapper.setProps({ header: { ...personal, id: 'genre:fantasy', kind: 'genre', title: 'Fantasy', lane: 'fantasy', sources: ['audible'] } })
    expect(about().text()).toBe('Your picks in fantasy, from what Audible listeners who liked your books also enjoyed')
    await wrapper.setProps({
      header: { ...personal, id: 'genre:nonfiction', kind: 'genre', title: 'Nonfiction from the lists', lane: 'nonfiction', sources: ['npr'] },
    })
    expect(about().text()).toBe('Your picks in nonfiction, from NPR Books We Love')
    await wrapper.setProps({ header: { ...personal, id: 'for_you', kind: 'for_you', title: 'For you' } })
    expect(about().exists()).toBe(false)

    const award = { ...header, id: 'award:nebula', kind: 'award', source: 'awards', awardId: 'nebula', title: 'Nebula Award 2026' } as const
    await wrapper.setProps({ header: { ...award, about: 'Chosen by working science fiction and fantasy writers.' } })
    expect(about().get('[data-discover-about-text]').text()).toBe('Chosen by working science fiction and fantasy writers.')
    const more = about().getComponent(RouterLinkStub)
    expect(more.text()).toBe('More')
    expect(more.props('to')).toEqual({ name: 'discover-award', params: { awardId: 'nebula-award' }, query: { year: '2026' } })
    expect(more.attributes('aria-label')).toBe('More about Nebula Award 2026')
    const long = Array.from({ length: 12 }, () => 'A long summary that runs well past two lines.').join(' ')
    await wrapper.setProps({ header: { ...award, about: long } })
    const clamped = about().get('[data-discover-about-text]')
    expect(clamped.text()).toBe(long)
    expect(clamped.findComponent(RouterLinkStub).exists()).toBe(false)
    expect(about().getComponent(RouterLinkStub).classes()).toContain('shrink-0')
    await wrapper.setProps({ header: award })
    expect(about().text()).toBe("From Wikipedia's award lists")
    expect(about().findComponent(RouterLinkStub).exists()).toBe(false)
    wrapper.unmount()
  })

  it("names every source in a Highly recommended book's why line, in cards and rows", async () => {
    width.value = 1500
    const named = pick('Named', {
      reason: { kind: 'list', listTitle: 'NPR Books We Love 2020', otherListCount: 2 },
      sources: ['Hugo Award winner 2020', 'NPR 2020', 'Goodreads Choice 2020'],
    })
    const featured = { ...header, kind: 'highly_recommended', source: 'top_picks', total: 1, items: [named] } satisfies DiscoverBrowseHeader
    const wrapper = mount(DiscoverHeaderSection, {
      props: {
        header: featured,
        viewMode: 'grid',
        coverSize: 120,
        gridGap: 12,
        rowDensity: 'comfortable',
        canRequest: false,
        busy: false,
        pending: null,
      },
      global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } },
    })
    await nextTick()
    expect(wrapper.get('article').text()).toContain('Hugo Award winner 2020, NPR 2020, Goodreads Choice 2020')
    expect(wrapper.get('article').text()).not.toContain('other lists')
    await wrapper.setProps({ viewMode: 'list' })
    expect(wrapper.get('article').text()).toContain('Hugo Award winner 2020, NPR 2020, Goodreads Choice 2020')
    width.value = 0
    wrapper.unmount()
  })

  it('renders only the covers that fit and reserves the sentiment line in the Highly recommended rail', async () => {
    width.value = 390
    const featured = {
      ...header,
      kind: 'highly_recommended',
      source: 'top_picks',
      total: 8,
      items: [pick('First', { sentiment: { readersPositive: 85, critics: null } }), ...header.items.slice(1)],
    } satisfies DiscoverBrowseHeader
    const wrapper = mount(DiscoverHeaderSection, {
      props: {
        header: featured,
        viewMode: 'grid',
        coverSize: 120,
        gridGap: 12,
        rowDensity: 'comfortable',
        canRequest: false,
        busy: false,
        pending: null,
      },
      global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } },
    })
    expect(wrapper.findAll('article')).toHaveLength(3)
    expect(wrapper.getComponent(RouterLinkStub).text()).toBe('Show all 8')
    expect(wrapper.findAll('article').map((card) => card.findAll('p').length)).toEqual([4, 4, 4])
    expect(wrapper.findAll('article')[1]?.findAll('p')[3]?.text()).toBe('')

    width.value = 1500
    await nextTick()
    expect(wrapper.findAll('article')).toHaveLength(8)
    expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(false)
    await wrapper.setProps({ header })
    expect(wrapper.findAll('article')[0]?.findAll('p')).toHaveLength(3)
    wrapper.unmount()
  })
})
