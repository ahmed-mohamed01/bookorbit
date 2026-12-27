import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import DiscoverCover from './DiscoverCover.vue'

const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })
const book = { title: 'Nova', authors: [], coverUrl: 'https://images.example.test/nova.jpg' }

function load(wrapper: ReturnType<typeof mount>, width: number, height: number) {
  const img = wrapper.get('img')
  Object.defineProperty(img.element, 'naturalWidth', { value: width })
  Object.defineProperty(img.element, 'naturalHeight', { value: height })
  return img.trigger('load')
}

describe('DiscoverCover', () => {
  it('reserves the slot, then fits the frame to a portrait cover without grey around it', async () => {
    const wrapper = mount(DiscoverCover, { props: { book, square: true }, global: { plugins: [i18n] } })
    const slot = wrapper.get('[data-discover-cover-slot]')
    expect(slot.classes()).toContain('aspect-square')
    expect(slot.classes()).toContain('bg-muted')
    await load(wrapper, 200, 300)
    expect(slot.classes()).not.toContain('bg-muted')
    expect(slot.classes()).toContain('aspect-square')
    expect(wrapper.get('[data-discover-cover-frame]').attributes('style')).toContain('width: 66.6')
  })

  it('keeps the same box and bottom-aligns a square image discovered after load', async () => {
    const wrapper = mount(DiscoverCover, { props: { book, square: false, natural: true }, global: { plugins: [i18n] } })
    await load(wrapper, 400, 400)
    expect(wrapper.get('[data-discover-cover-slot]').classes()).toContain('aspect-2/3')
    expect(wrapper.get('[data-discover-cover-frame]').attributes('style')).toContain('bottom: 0')
  })

  it('leaves the frame full size when the cover already matches the slot', async () => {
    const wrapper = mount(DiscoverCover, { props: { book, square: false }, global: { plugins: [i18n] } })
    await load(wrapper, 400, 600)
    expect(wrapper.get('[data-discover-cover-frame]').attributes('style')).toContain('inset: 0')
  })

  it('keeps the generated placeholder at the slot size when there is no cover', () => {
    const wrapper = mount(DiscoverCover, { props: { book: { title: 'Nova', authors: [] }, square: true }, global: { plugins: [i18n] } })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get('[data-discover-cover-frame]').attributes('style')).toContain('inset: 0')
  })
})
