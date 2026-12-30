import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { pick } from '../__tests__/fixtures'
import DiscoverAlsoLiked from './DiscoverAlsoLiked.vue'
import DiscoverCover from './DiscoverCover.vue'

describe('DiscoverAlsoLiked cover slot', () => {
  it('keeps its portrait cover outside the rows', () => {
    const wrapper = mount(DiscoverAlsoLiked, {
      props: { books: [{ book: pick('Salt and Clockwork'), threads: 4 }] },
      global: { stubs: { BookCoverPlaceholder: true } },
    })
    expect(wrapper.getComponent(DiscoverCover).props('shape')).toBe('portrait')
    wrapper.unmount()
  })
})
