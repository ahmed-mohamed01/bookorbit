import { BookOpen } from '@lucide/vue'
import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { absent, pick } from '../__tests__/fixtures'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverCover from './DiscoverCover.vue'
import BookCardHoverPanel from '@/features/book/components/BookCardHoverPanel.vue'

const stubs = { RouterLink: RouterLinkStub, BookCoverPlaceholder: true }

describe('Discover cover actions', () => {
  it('hides cover badges when the dock is visible for keyboard focus', () => {
    const book = pick('Nova', { saved: true, read: true })
    const wrapper = mount(DiscoverCard, {
      props: { book, shape: 'row', canRequest: true, pending: null, busy: false },
      global: { stubs },
    })

    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('[&:has(:focus-visible)_[data-discover-cover-badge]]:opacity-0')
    expect(wrapper.get('[data-discover-saved-corner]').classes()).toContain('group-has-[:focus-visible]/cover:opacity-0')
    wrapper.unmount()
  })

  it('reuses the library hover panel and puts the bookmark inside the dock', async () => {
    const book = pick('Nova', { saved: true, authors: ['Samuel Delany'], read: true })
    const wrapper = mount(DiscoverCard, {
      props: { book, shape: 'row', canRequest: true, pending: null, busy: false },
      global: { stubs },
    })
    const panel = wrapper.getComponent(BookCardHoverPanel)
    expect(panel.get('[data-testid="grid-card-hover-title"]').text()).toBe('Nova')
    expect(panel.get('[data-testid="grid-card-hover-author"]').text()).toBe('Samuel Delany')
    expect(panel.get('button[aria-pressed="true"]').attributes('aria-label')).toBe('Unsave Nova')
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(1)
    expect(wrapper.find('[data-discover-saved-corner]').exists()).toBe(true)
    const primary = panel.get('[data-testid="grid-card-primary-action"]')
    expect(primary.text()).toBe('Request')
    await primary.trigger('click')
    expect(wrapper.emitted('request')?.[0]).toEqual([book])
    const cover = wrapper.get('[data-discover-work="Nova"]')
    await cover.trigger('click')
    await panel.get('[data-testid="grid-card-quick-view"]').trigger('click')
    expect(wrapper.emitted('detail')).toEqual([
      [book, cover.element],
      [book, cover.element],
    ])

    await wrapper.setProps({ book: { ...book, saved: undefined, ebook: { ...absent, ownedBookId: 7 } } })
    expect(primary.text()).toBe('Open')
    expect(wrapper.find('[data-discover-saved-corner]').exists()).toBe(false)

    const requested = { ...absent, requestId: 4, requestStatus: 'pending' as const }
    await wrapper.setProps({ book: { ...book, ebook: requested, audiobook: requested } })
    expect(primary.text()).toBe('Requested')
    expect(primary.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('Discover card cover slot', () => {
  it('gives a row card the 5:6 slot and hands it to the cover', () => {
    const wrapper = mount(DiscoverCard, {
      props: { book: pick('Nova'), shape: 'row', canRequest: false, pending: null, busy: false },
      global: { stubs },
    })
    expect(wrapper.getComponent(DiscoverCover).props('shape')).toBe('row')
    expect(wrapper.get('article').classes()).toContain('w-[190px]')
    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('aspect-[5/6]')
    wrapper.unmount()
  })

  it('keeps a card without a slot, such as an award nominee, at the portrait size', () => {
    const wrapper = mount(DiscoverCard, {
      props: { book: pick('Nova'), canRequest: false, pending: null, busy: false },
      global: { stubs },
    })
    expect(wrapper.getComponent(DiscoverCover).props('shape')).toBe('portrait')
    expect(wrapper.get('article').classes()).toContain('w-[127px]')
    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('aspect-2/3')
    wrapper.unmount()
  })

  it('holds a 5:6 row skeleton with a portrait box on the bottom edge while loading', () => {
    const wrapper = mount(DiscoverCard, {
      props: { shape: 'row', canRequest: false, pending: null, busy: false },
      global: { stubs },
    })
    const slot = wrapper.get('[data-discover-skeleton-slot]')
    expect(slot.classes()).toContain('aspect-[5/6]')
    expect(slot.classes()).not.toContain('bg-muted')
    const box = wrapper.get('[data-discover-skeleton-frame]')
    expect(box.classes()).toContain('aspect-2/3')
    expect(box.classes()).toContain('bottom-0')
    expect(box.classes()).toContain('bg-muted')
    wrapper.unmount()
  })
})

it('leaves the library dock primary action enabled and its accessory slot empty by default', () => {
  const wrapper = mount(BookCardHoverPanel, {
    props: {
      action: { icon: BookOpen, label: 'Read', ariaLabel: 'Start reading', progress: null, progressLabel: null },
      ownKeys: [],
      showFormats: false,
      title: null,
      author: null,
      showMenu: false,
      menuLabel: '',
    },
  })
  const dock = wrapper.get('[data-testid="grid-card-dock"]')
  expect(dock.findAll('button')).toHaveLength(2)
  expect(dock.get('[data-testid="grid-card-primary-action"]').attributes()).not.toHaveProperty('disabled')
  expect(dock.get('[data-testid="grid-card-primary-label"]').text()).toBe('Read')
  wrapper.unmount()
})
