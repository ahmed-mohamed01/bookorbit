import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { useNarrationReaderLayer } from '../composables/useNarrationReaderLayer'
import MediaOverlayStartButton from './MediaOverlayStartButton.vue'

enableAutoUnmount(afterEach)

describe('MediaOverlayStartButton', () => {
  it('registers the layer even while the pill is hidden', () => {
    const { readerLayer: layer } = useNarrationReaderLayer()
    const wrapper = mount(MediaOverlayStartButton, { props: { visible: false } })

    expect(layer.value).toBe(wrapper.element)
    expect(wrapper.find('button').exists()).toBe(false)

    wrapper.unmount()
    expect(layer.value).toBeNull()
  })

  it('centres the absolute pill inside the reader layer above the footer', () => {
    const wrapper = mount(MediaOverlayStartButton, { props: { visible: true }, global: { stubs: { transition: false } } })
    const pill = wrapper.get('button')

    expect(wrapper.classes()).toEqual(expect.arrayContaining(['absolute', 'inset-x-0', 'bottom-0', 'h-0']))
    expect(pill.element.parentElement).toBe(wrapper.element)
    expect(pill.classes()).toEqual(
      expect.arrayContaining([
        'absolute',
        'left-1/2',
        '-translate-x-1/2',
        'bottom-[max(3.5rem,var(--now-playing-clearance,0px),var(--tts-mini-player-clearance,0px))]',
      ]),
    )
  })

  it('asks the reader to start narration', async () => {
    const wrapper = mount(MediaOverlayStartButton, { props: { visible: true } })

    await wrapper.find('button').trigger('click')

    expect(wrapper.emitted('start')).toHaveLength(1)
  })
})
