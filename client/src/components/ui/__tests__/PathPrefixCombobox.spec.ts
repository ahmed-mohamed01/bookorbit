import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import PathPrefixCombobox from '../PathPrefixCombobox.vue'

enableAutoUnmount(afterEach)

function open() {
  const wrapper = mount(PathPrefixCombobox, {
    props: { modelValue: '/bo', options: ['/books', '/more'], placeholder: '/books', label: 'Folder', testid: 'folder' },
  })
  const input = wrapper.get('input')
  function enter(): boolean {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.element.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { wrapper, input, enter }
}

describe('PathPrefixCombobox', () => {
  it('closes the open list on Enter instead of submitting the form, which the next Enter does', async () => {
    const { wrapper, input, enter } = open()
    await input.trigger('focus')
    expect(wrapper.find('[role="option"]').isVisible()).toBe(true)

    expect(enter()).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="option"]').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(enter()).toBe(false)
  })
})
