import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { DiscoverAwardMention, DiscoverItem, DiscoverSection } from '@bookorbit/types'
import DiscoverBookDetails from './DiscoverBookDetails.vue'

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
})
