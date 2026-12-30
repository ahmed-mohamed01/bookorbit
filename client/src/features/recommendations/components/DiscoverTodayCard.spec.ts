import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { pick } from '../__tests__/fixtures'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverTodayCard from './DiscoverTodayCard.vue'

function mountCard(book = pick('Nova')) {
  return mount(DiscoverTodayCard, {
    props: { book, canRequest: false, busy: false, pending: null },
    global: {
      stubs: {
        RouterLink: RouterLinkStub,
        DiscoverCover: true,
        DiscoverBookAction: true,
        DiscoverRequestButton: true,
      },
    },
  })
}

describe('DiscoverTodayCard', () => {
  it.each([
    { audibleId: 'B000000001', shape: 'square' },
    { audibleId: null, shape: 'portrait' },
  ])('keeps its own cover shape outside the rows (audible=$audibleId)', ({ audibleId, shape }) => {
    const wrapper = mount(DiscoverTodayCard, {
      props: { book: pick('Nova', { audibleId }), canRequest: false, busy: false, pending: null },
      global: { stubs: { RouterLink: RouterLinkStub, BookCoverPlaceholder: true } },
    })
    expect(wrapper.getComponent(DiscoverCover).props('shape')).toBe(shape)
    wrapper.unmount()
  })

  it('shows the description without its all-caps marketing run', () => {
    const wrapper = mountCard(
      pick('Nova', {
        description:
          'HUGO AWARD WINNER WORLD FANTASY AWARD WINNER NATIONAL BESTSELLER A Holmes and Watson-style detective duo take the stage in this mystery.',
      }),
    )
    expect(wrapper.get('[data-discover-today-description]').text()).toBe('A Holmes and Watson-style detective duo take the stage in this mystery.')
    wrapper.unmount()
  })

  it('shows no description paragraph when the book has none', () => {
    const wrapper = mountCard(pick('Nova', { description: null }))
    expect(wrapper.find('[data-discover-today-description]').exists()).toBe(false)
    wrapper.unmount()
  })
})

it('uses one aligned action row for Requested, the bookmark and Not interested', async () => {
  const requested = { ownedBookId: null, requestId: 1, requestStatus: 'pending' as const }
  const wrapper = mount(DiscoverTodayCard, {
    props: {
      book: pick('Nova', { ebook: requested, audiobook: requested }),
      listTitle: 'From the web',
      canRequest: true,
      busy: false,
      pending: null,
    },
    global: { stubs: { RouterLink: RouterLinkStub, DiscoverCover: true } },
  })
  const dismiss = wrapper.get('button[aria-label="Not interested in Nova"]')
  const actions = dismiss.element.parentElement!
  expect(actions.classList.contains('items-center')).toBe(true)
  expect(actions.querySelector('button[aria-label="Save Nova"]')).not.toBeNull()
  expect(wrapper.get('button[aria-label="Save Nova"]').classes()).toContain('text-cover-chip-foreground')
  const requestedButton = [...actions.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Requested')
  expect(requestedButton?.disabled).toBe(true)
  expect(requestedButton?.classList.contains('border')).toBe(true)
  expect(wrapper.text()).toContain("Today's pick from the lists")
  await dismiss.trigger('click')
  expect(wrapper.emitted('dismiss')).toHaveLength(1)
  wrapper.unmount()
})

it('keeps the same Request treatment on both heroes and emits the request', async () => {
  const book = pick('Nova')
  const wrapper = mount(DiscoverTodayCard, {
    props: { book, canRequest: true, busy: false, pending: null },
    global: { stubs: { RouterLink: RouterLinkStub, DiscoverCover: true } },
  })
  const request = () => wrapper.get('button[aria-label^="Request Nova"]')
  expect(request().classes()).toContain('bg-primary')
  const classes = request().classes()
  await wrapper.setProps({ listTitle: 'Reader picks' })
  expect(request().classes()).toEqual(classes)
  await request().trigger('click')
  expect(wrapper.emitted('request')).toEqual([[book]])
})
