import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import SettingsSegmented from '../SettingsSegmented.vue'

enableAutoUnmount(afterEach)

function open() {
  const onPageKey = vi.fn<(event: KeyboardEvent) => void>()
  const wrapper = mount(SettingsSegmented, {
    props: {
      modelValue: 'b',
      label: 'Show',
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
        { value: 'c', label: 'C' },
      ],
    },
    attrs: { onKeydown: onPageKey },
    attachTo: document.body,
  })
  const chosen = wrapper.findAll('[role="radio"]')[1]!
  ;(chosen.element as HTMLElement).focus()
  return { wrapper, chosen, onPageKey }
}

describe('SettingsSegmented', () => {
  it('moves with left and right', async () => {
    const { wrapper, chosen } = open()
    await chosen.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['c']])
  })

  it('leaves up and down to the page', async () => {
    const { wrapper, chosen, onPageKey } = open()
    await chosen.trigger('keydown', { key: 'ArrowDown' })
    await chosen.trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(onPageKey.mock.calls.map(([event]) => event.defaultPrevented)).toEqual([false, false])
  })

  it('does nothing when the chosen segment is clicked again', async () => {
    const { wrapper, chosen } = open()
    await chosen.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})
