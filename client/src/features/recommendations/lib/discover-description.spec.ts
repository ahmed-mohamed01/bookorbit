import { describe, expect, it } from 'vitest'
import { isLongDescription } from './discover-description'

describe('isLongDescription', () => {
  it('needs no Read more for a short blurb or none at all', () => {
    expect(isLongDescription(null)).toBe(false)
    expect(isLongDescription('')).toBe(false)
    expect(isLongDescription('A stranded astronaut science-solves his way home.')).toBe(false)
  })

  it('offers Read more for a long blurb', () => {
    expect(isLongDescription('word '.repeat(80))).toBe(true)
  })

  it('offers Read more for a short blurb split over more lines than the box shows', () => {
    expect(isLongDescription('One\nTwo\nThree\nFour\nFive')).toBe(true)
  })
})
