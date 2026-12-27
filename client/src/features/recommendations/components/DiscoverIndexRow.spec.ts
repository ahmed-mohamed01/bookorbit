import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { DiscoverItem, DiscoverItemSentiment } from '@bookorbit/types'
import { absent, pick } from '../__tests__/fixtures'
import DiscoverIndexRow from './DiscoverIndexRow.vue'

describe('DiscoverIndexRow', () => {
  it.each<{ sentiment?: DiscoverItemSentiment; text: string }>([
    { sentiment: { readersPositive: 86, critics: 'positive' }, text: 'Listeners 86% | Critics Positive' },
    { sentiment: { readersPositive: 0, critics: null }, text: 'Listeners 0%' },
    { sentiment: { readersPositive: null, critics: 'negative' }, text: 'Critics Negative' },
    { sentiment: { readersPositive: null, critics: null }, text: '' },
    { text: '' },
  ])('shows only the sentiment parts present on Highly recommended rows ($text)', async ({ sentiment, text }) => {
    const wrapper = mount(DiscoverIndexRow, {
      props: {
        book: pick('Nova', { authors: ['Samuel Delany'], sentiment, reason: { kind: 'seeds', seedTitle: 'Dune', otherSeedCount: 0 } }),
        density: 'compact',
        square: true,
        showSentiment: true,
        canRequest: true,
        busy: false,
        pending: null,
      },
      global: { stubs: { BookCoverPlaceholder: true, RouterLink: RouterLinkStub } },
    })
    expect(wrapper.text()).toBe(`NovaSamuel DelanyLike Dune${text}Request`)
    await wrapper.setProps({ showSentiment: false })
    expect(wrapper.text()).toBe('NovaSamuel DelanyLike DuneRequest')
    wrapper.unmount()
  })

  it.each<{ signal: NonNullable<DiscoverItem['signals']>[number]; text: string }>([
    {
      signal: { kind: 'feel', seedTitle: 'Beware of Chicken', traits: ['lighthearted', 'funny'] },
      text: 'Lighthearted and funny, like Beware of Chicken',
    },
    { signal: { kind: 'feel', seedTitle: 'Anathem', traits: ['dense'] }, text: 'Dense, like Anathem' },
    { signal: { kind: 'comparison', seedTitle: 'Anathem', by: 'critic' }, text: 'Critics compare it to Anathem' },
    { signal: { kind: 'shared_lists', seedTitle: 'Mistborn', count: 12, from: 'lists' }, text: 'On 12 reader lists with Mistborn' },
    { signal: { kind: 'shared_lists', seedTitle: 'Anathem', count: 1, from: 'threads' }, text: 'Recommended in a thread about Anathem' },
  ])("says how a pick relates to the reader's books ($text)", ({ signal, text }) => {
    const wrapper = mount(DiscoverIndexRow, {
      props: {
        book: pick('Nova', { authors: ['Samuel Delany'], signals: [signal], reason: { kind: 'seeds', seedTitle: 'Dune', otherSeedCount: 0 } }),
        density: 'compact',
        square: true,
        canRequest: true,
        busy: false,
        pending: null,
      },
      global: { stubs: { BookCoverPlaceholder: true, RouterLink: RouterLinkStub } },
    })
    expect(wrapper.text()).toBe(`NovaSamuel Delany${text}Request`)
    wrapper.unmount()
  })

  it('names the awards of a Highly recommended book, and only the result on an award row', async () => {
    const book = pick('Embassytown', { authors: ['China Mieville'], reason: { kind: 'award', result: 'nominee' } })
    const wrapper = mount(DiscoverIndexRow, {
      props: {
        book: { ...book, sources: ['Locus SF winner 2012', 'Hugo nominee 2012'] },
        density: 'compact',
        square: true,
        canRequest: true,
        busy: false,
        pending: null,
      },
      global: { stubs: { BookCoverPlaceholder: true, RouterLink: RouterLinkStub } },
    })
    expect(wrapper.text()).toContain('Locus SF winner 2012, Hugo nominee 2012')
    expect(wrapper.text()).not.toContain('Nominee')
    await wrapper.setProps({ book })
    expect(wrapper.text()).toBe('EmbassytownChina MievilleNomineeRequest')
    wrapper.unmount()
  })

  it('uses the existing library action and marks a read book', () => {
    const wrapper = mount(DiscoverIndexRow, {
      props: {
        book: pick('Nova', { ebook: { ...absent, ownedBookId: 8 }, read: true }),
        density: 'compact',
        square: true,
        canRequest: true,
        busy: false,
        pending: null,
      },
      global: { stubs: { BookCoverPlaceholder: true, RouterLink: RouterLinkStub } },
    })
    expect(wrapper.get('[data-discover-read]').text()).toBe('Read')
    expect(wrapper.getComponent(RouterLinkStub).text()).toBe('Open')
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'book-detail', params: { bookId: 8 } })
    wrapper.unmount()
  })

  it('gives the action one fixed width in every state', () => {
    const states = [pick('Nova'), pick('Nova', { ebook: { ...absent, ownedBookId: 8 } })]
    for (const book of states) {
      const wrapper = mount(DiscoverIndexRow, {
        props: { book, density: 'compact', square: true, canRequest: true, busy: false, pending: null },
        global: { stubs: { BookCoverPlaceholder: true, RouterLink: RouterLinkStub } },
      })
      const action = wrapper.find('button:not([data-discover-work]), a')
      expect((action.exists() ? action : wrapper.getComponent(RouterLinkStub)).classes()).toContain('w-[clamp(4.5rem,24vw,7rem)]')
      wrapper.unmount()
    }
  })
})
