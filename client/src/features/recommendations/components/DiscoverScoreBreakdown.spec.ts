import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import DiscoverScoreBreakdown from './DiscoverScoreBreakdown.vue'

it('omits zero-max score parts and keeps the total and zero-point parts that could score', () => {
  const zeroMax = { points: 0, max: 0 }
  const wrapper = mount(DiscoverScoreBreakdown, {
    props: {
      score: {
        readers: zeroMax,
        taste: { points: 36.7, max: 60 },
        reception: { points: 7, max: 10 },
        critics: zeroMax,
        awards: { points: 0, max: 10 },
        lane: zeroMax,
      },
    },
  })
  expect(wrapper.get('summary').text()).toContain('44')
  expect(wrapper.findAll('li').map((row) => row.text())).toEqual([
    expect.stringContaining('37/60'),
    expect.stringContaining('7/10'),
    expect.stringContaining('0/10'),
  ])
  wrapper.unmount()
})
