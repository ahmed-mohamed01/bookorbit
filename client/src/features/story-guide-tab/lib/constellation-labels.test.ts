import { describe, expect, it } from 'vitest'
import { WHOLE_MAP } from './constellation-focus'
import { keepApart, placeLabels } from './constellation-labels'

describe('keepApart', () => {
  it('keeps names in rank order and drops one that would overlap a kept name', () => {
    const box = (key: string, left: number, top: number) => ({ key, left, top, right: left + 40, bottom: top + 10 })
    expect([...keepApart([box('first', 0, 0), box('over', 20, 5), box('clear', 50, 0), box('below', 20, 10)])]).toEqual(['first', 'clear', 'below'])
  })
})

describe('placeLabels', () => {
  const star = (key: string, x: number, y: number) => ({ key, name: key, x, y, radius: 5 })

  it('puts a name near the right edge on the left of its star', () => {
    const labels = placeLabels([star('middle', 300, 260), star('edge', 800, 100)], WHOLE_MAP, 1, null)
    expect(labels.get('middle')!.anchor).toBe('start')
    expect(labels.get('edge')!.anchor).toBe('end')
  })

  it('leaves out names outside the view, above and below too, except the pick', () => {
    const zoomed = { scale: 2, x: 0, y: 0 }
    const labels = placeLabels([star('inside', 100, 100), star('below', 100, 400), star('picked', 100, 500)], zoomed, 0.5, 'picked')
    expect([...labels.keys()]).toEqual(['inside', 'picked'])
  })
})
