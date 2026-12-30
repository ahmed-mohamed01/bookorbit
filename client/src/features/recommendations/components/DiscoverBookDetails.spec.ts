import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import type { DiscoverAwardMention, DiscoverItem, DiscoverSection } from '@bookorbit/types'
import DiscoverBookDetails from './DiscoverBookDetails.vue'
import DiscoverCover from './DiscoverCover.vue'

const awards: DiscoverAwardMention[] = Array.from({ length: 8 }, (_, index) => ({
  awardId: 'hugo',
  title: 'Hugo Award',
  category: 'Best Novel',
  year: 2010 + index,
  result: 'nominee',
}))
const missing = { ownedBookId: null, requestId: null, requestStatus: null }
const book = (workKey: string) =>
  ({ workKey, title: workKey, authors: [], year: null, awards, ebook: missing, audiobook: missing }) as unknown as DiscoverItem
const section: DiscoverSection = { id: 'personal', title: 'For you', kind: 'for_you', items: [] }

describe('DiscoverBookDetails', () => {
  it('folds the awards again for another book, but not when the same book updates', async () => {
    const wrapper = mount(DiscoverBookDetails, {
      props: { book: book('first'), section, canRequest: false, busy: false, pending: null },
      global: { stubs: { RouterLink: RouterLinkStub, SheetTitle: true, DiscoverCover: true, DiscoverBookAction: true, DiscoverOpinions: true } },
    })
    const medals = () => wrapper.findAll('[data-award-entry]').length
    expect(medals()).toBe(6)
    await wrapper.get('button[aria-expanded="false"]').trigger('click')
    expect(medals()).toBe(8)
    await wrapper.setProps({ book: book('first') })
    expect(medals()).toBe(8)
    await wrapper.setProps({ book: book('second') })
    expect(medals()).toBe(6)
    wrapper.unmount()
  })
  it('gives each open book its own description id', () => {
    const props = { section, canRequest: false, busy: false, pending: null }
    const trail = defineComponent(() => () => [
      h(DiscoverBookDetails, { ...props, book: { ...book('first'), description: 'word '.repeat(200) } as DiscoverItem }),
      h(DiscoverBookDetails, { ...props, book: { ...book('second'), description: 'word '.repeat(200) } as DiscoverItem }),
    ])
    const wrapper = mount(trail, {
      global: { stubs: { RouterLink: RouterLinkStub, SheetTitle: true, DiscoverCover: true, DiscoverBookAction: true, DiscoverOpinions: true } },
    })
    const controls = wrapper
      .findAll('button[aria-controls]')
      .filter((button) => button.text() === 'Read more')
      .map((button) => button.attributes('aria-controls')!)
    expect(controls).toHaveLength(2)
    expect(new Set(controls).size).toBe(2)
    for (const id of controls) expect(wrapper.find(`[id="${id}"]`).exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps only the lists in the line under the author when the medals name the awards', () => {
    const mount_ = (awardsShown: DiscoverAwardMention[]) =>
      mount(DiscoverBookDetails, {
        props: {
          book: { ...book('gods'), awards: awardsShown, sources: ['Hugo winner 2002', 'BSFA nominee 2002', 'NPR 2020'] } as DiscoverItem,
          section,
          canRequest: false,
          busy: false,
          pending: null,
        },
        global: { stubs: { RouterLink: RouterLinkStub, SheetTitle: true, DiscoverCover: true, DiscoverBookAction: true, DiscoverOpinions: true } },
      })
    const withMedals = mount_(awards)
    expect(withMedals.text()).toContain('NPR 2020')
    expect(withMedals.text()).not.toContain('Hugo winner 2002')
    withMedals.unmount()
    const without = mount_([])
    expect(without.text()).toContain('Hugo winner 2002, BSFA nominee 2002')
    without.unmount()
  })
  it('says why once: no line under the author when Why this pick names the same book, and no Audible rating there', () => {
    const wrapper = mount(DiscoverBookDetails, {
      props: {
        book: {
          ...book('pick'),
          awards: [],
          reason: { kind: 'seeds', seedTitle: 'Dune', otherSeedCount: 2 },
          signals: [
            { kind: 'seeds', seedTitle: 'Dune', otherSeedCount: 2 },
            { kind: 'rating', source: 'audible', average: 4.6, count: 12000 },
          ],
        } as DiscoverItem,
        section,
        canRequest: false,
        busy: false,
        pending: null,
      },
      global: { stubs: { RouterLink: RouterLinkStub, SheetTitle: true, DiscoverCover: true, DiscoverBookAction: true, DiscoverOpinions: true } },
    })
    expect(wrapper.text().match(/Like Dune/g)).toHaveLength(1)
    expect(wrapper.text()).toContain('Like Dune and 2 others')
    expect(wrapper.text()).not.toContain('on Audible')
    wrapper.unmount()
  })

  it('keeps its square pick cover and portrait award cover outside the rows', () => {
    const mount_ = (kind: DiscoverSection['kind']) =>
      mount(DiscoverBookDetails, {
        props: { book: book('cover'), section: { ...section, kind }, canRequest: false, busy: false, pending: null },
        global: {
          stubs: { RouterLink: RouterLinkStub, SheetTitle: true, DiscoverBookAction: true, DiscoverOpinions: true, BookCoverPlaceholder: true },
        },
      })
    const picks = mount_('for_you')
    expect(picks.getComponent(DiscoverCover).props('shape')).toBe('square')
    picks.unmount()
    const awards = mount_('award')
    expect(awards.getComponent(DiscoverCover).props('shape')).toBe('portrait')
    awards.unmount()
  })
})
