import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import DiscoverCover from './DiscoverCover.vue'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'

const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })
const portrait = { title: 'Nova', authors: [], coverUrl: 'https://images.example.test/nova.jpg' }

interface CoverProps {
  book: { title: string; authors: string[]; coverUrl?: string; audibleId?: string | null }
  shape?: 'square' | 'portrait' | 'row'
  natural?: boolean
}

function mountCover(props: CoverProps) {
  return mount(DiscoverCover, { props, global: { plugins: [i18n], stubs: { BookCoverPlaceholder: true } } })
}

function load(wrapper: ReturnType<typeof mount>, width: number, height: number) {
  const img = wrapper.get('img')
  Object.defineProperty(img.element, 'naturalWidth', { value: width })
  Object.defineProperty(img.element, 'naturalHeight', { value: height })
  return img.trigger('load')
}

function frame(wrapper: ReturnType<typeof mount>) {
  return wrapper.get('[data-discover-cover-frame]').attributes('style') ?? ''
}

describe('DiscoverCover', () => {
  it('reserves a 5:6 row slot, then fits a 2:3 cover without grey around it', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'row' })
    const slot = wrapper.get('[data-discover-cover-slot]')
    expect(slot.classes()).toContain('aspect-[5/6]')
    expect(slot.classes()).not.toContain('bg-muted')
    await load(wrapper, 200, 300)
    expect(slot.classes()).not.toContain('bg-muted')
    expect(slot.classes()).toContain('aspect-[5/6]')
    expect(frame(wrapper)).toContain('width: 80%')
    expect(frame(wrapper)).toContain('height: 100%')
  })

  it('keeps a square audiobook the full slot width and lines it up on the bottom edge', async () => {
    const wrapper = mountCover({ book: { ...portrait, audibleId: 'B000000001' }, shape: 'row' })
    await load(wrapper, 400, 400)
    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('aspect-[5/6]')
    expect(frame(wrapper)).toContain('width: 100%')
    expect(frame(wrapper)).toMatch(/height: 83\.33/)
    expect(frame(wrapper)).toContain('bottom: 0')
  })

  it('holds a cover taller than 2:3 at the slot height', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'row' })
    await load(wrapper, 300, 600)
    expect(frame(wrapper)).toContain('width: 60%')
    expect(frame(wrapper)).toContain('height: 100%')
  })

  it('bottom-aligns an odd, wider-than-square cover inside the row slot', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'row' })
    await load(wrapper, 600, 500)
    expect(frame(wrapper)).toContain('width: 100%')
    expect(frame(wrapper)).toMatch(/height: 69\.4/)
    expect(frame(wrapper)).toContain('bottom: 0')
  })

  it('shows the likely portrait frame at the bottom before an ebook loads', () => {
    const wrapper = mountCover({ book: portrait, shape: 'row' })
    expect(frame(wrapper)).toContain('width: 80%')
    expect(frame(wrapper)).toContain('height: 100%')
    expect(wrapper.get('[data-discover-cover-slot]').classes()).not.toContain('bg-muted')
  })

  it('shows the likely square frame at the bottom before an audiobook loads', () => {
    const wrapper = mountCover({ book: { ...portrait, audibleId: 'B000000001' }, shape: 'row' })
    expect(frame(wrapper)).toContain('width: 100%')
    expect(frame(wrapper)).toMatch(/height: 83\.33/)
    expect(frame(wrapper)).toContain('bottom: 0')
  })

  it('falls back to the likely ebook frame and placeholder when the image fails', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'row' })
    await wrapper.get('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.findComponent(BookCoverPlaceholder).exists()).toBe(true)
    expect(frame(wrapper)).toContain('width: 80%')
    expect(wrapper.getComponent(BookCoverPlaceholder).props('isAudio')).toBe(false)
  })

  it('draws the generated placeholder at the likely shape when there is no cover', () => {
    const ebook = mountCover({ book: { title: 'Nova', authors: [] }, shape: 'row' })
    expect(ebook.find('img').exists()).toBe(false)
    expect(frame(ebook)).toContain('width: 80%')
    expect(ebook.getComponent(BookCoverPlaceholder).props('isAudio')).toBe(false)

    const audio = mountCover({ book: { title: 'Nova', authors: [], audibleId: 'B000000001' }, shape: 'row' })
    expect(audio.find('img').exists()).toBe(false)
    expect(frame(audio)).toContain('width: 100%')
    expect(frame(audio)).toMatch(/height: 83\.33/)
    expect(audio.getComponent(BookCoverPlaceholder).props('isAudio')).toBe(true)
  })

  it('keeps the square slot for audiobook covers outside the rows', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'square' })
    const slot = wrapper.get('[data-discover-cover-slot]')
    expect(slot.classes()).toContain('aspect-square')
    expect(slot.classes()).toContain('bg-muted')
    await load(wrapper, 200, 300)
    expect(slot.classes()).not.toContain('bg-muted')
    expect(frame(wrapper)).toContain('width: 66.6')
  })

  it('keeps the portrait slot and bottom-aligns a square image discovered after load', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'portrait', natural: true })
    await load(wrapper, 400, 400)
    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('aspect-2/3')
    expect(frame(wrapper)).toContain('bottom: 0')
  })

  it('leaves the frame full size when the cover already matches the portrait slot', async () => {
    const wrapper = mountCover({ book: portrait, shape: 'portrait' })
    await load(wrapper, 400, 600)
    expect(frame(wrapper)).toContain('inset: 0')
  })

  it('keeps the generated placeholder at the square slot size outside the rows', () => {
    const wrapper = mountCover({ book: { title: 'Nova', authors: [] }, shape: 'square' })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(frame(wrapper)).toContain('inset: 0')
  })
})
