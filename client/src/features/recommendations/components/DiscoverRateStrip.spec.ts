import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DiscoverRateStrip from './DiscoverRateStrip.vue'
import DiscoverCover from './DiscoverCover.vue'

describe('DiscoverRateStrip cover slot', () => {
  it('keeps its portrait thumbnail outside the rows', () => {
    const wrapper = mount(DiscoverRateStrip, {
      props: { books: [{ bookId: 7, title: 'Nova', authors: [] }] },
      global: { stubs: { PersonalRatingStars: true, BookCoverPlaceholder: true } },
    })
    expect(wrapper.getComponent(DiscoverCover).props('shape')).toBe('portrait')
    wrapper.unmount()
  })
})
