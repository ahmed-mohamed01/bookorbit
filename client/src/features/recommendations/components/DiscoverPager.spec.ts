import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DiscoverPager from './DiscoverPager.vue'

describe('DiscoverPager', () => {
  it('marks the displayed page and sends a new page number on navigation', async () => {
    const wrapper = mount(DiscoverPager, { props: { page: 2, pageCount: 20 } })
    expect(wrapper.get('[aria-current="page"]').text()).toBe('2')
    await wrapper.get('[aria-label="Go to page 3"]').trigger('click')
    expect(wrapper.emitted('page')).toEqual([[3]])
    expect(wrapper.get('[aria-current="page"]').text()).toBe('2')
    await wrapper.setProps({ page: 1, pageCount: 1 })
    expect(wrapper.find('nav').exists()).toBe(false)
    wrapper.unmount()
  })
})
