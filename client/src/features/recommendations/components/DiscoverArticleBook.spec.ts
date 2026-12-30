import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { DiscoverArticleBook } from '@bookorbit/types'
import ArticleBook from './DiscoverArticleBook.vue'
import DiscoverCover from './DiscoverCover.vue'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'

const entry: DiscoverArticleBook = { position: 1, title: 'Glass Orchard', author: 'Ilya Ward', series: 'Tideglass' }

function mountBook(list: boolean) {
  return mount(ArticleBook, {
    props: { entry, list, density: 'comfortable', canRequest: false, busy: false, submitting: false, requested: false },
    global: { stubs: { DiscoverRequestButton: true, BookCoverPlaceholder: true } },
  })
}

describe('DiscoverArticleBook cover slot', () => {
  it('puts an article in the grid in the 5:6 row slot with its likely 2:3 art on the bottom edge', () => {
    const wrapper = mountBook(false)
    const cover = wrapper.getComponent(DiscoverCover)
    expect(cover.props('shape')).toBe('row')
    expect(cover.props('natural')).toBe(true)
    expect(cover.get('[data-discover-cover-slot]').classes()).toContain('aspect-[5/6]')
    expect(cover.get('[data-discover-cover-frame]').attributes('style')).toContain('width: 80%')
    expect(cover.getComponent(BookCoverPlaceholder).props('isAudio')).toBe(false)
    wrapper.unmount()
  })

  it('keeps an article in the list in the square thumbnail slot', () => {
    const wrapper = mountBook(true)
    const cover = wrapper.getComponent(DiscoverCover)
    expect(cover.props('shape')).toBe('square')
    expect(cover.props('flat')).toBe(true)
    expect(cover.get('[data-discover-cover-slot]').classes()).toContain('aspect-square')
    wrapper.unmount()
  })
})
