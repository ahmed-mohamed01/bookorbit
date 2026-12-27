import { describe, expect, it } from 'vitest'
import { cardDescription, isLongDescription } from './discover-description'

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

describe('cardDescription', () => {
  it('drops a leading run of all-caps marketing copy', () => {
    const text =
      'HUGO AWARD WINNER WORLD FANTASY AWARD WINNER NATIONAL BESTSELLER A Holmes and Watson-style detective duo take the stage in this mystery.'
    expect(cardDescription(text)).toBe('A Holmes and Watson-style detective duo take the stage in this mystery.')
  })

  it('leaves a normal description unchanged', () => {
    const text = 'A stranded astronaut science-solves her way home.'
    expect(cardDescription(text)).toBe(text)
  })

  it('keeps a single capital letter at the start of a sentence', () => {
    expect(cardDescription('A Holmes and Watson-style duo take the stage.')).toBe('A Holmes and Watson-style duo take the stage.')
    expect(cardDescription('I finally found the door.')).toBe('I finally found the door.')
  })

  it('returns null for missing or empty text', () => {
    expect(cardDescription(null)).toBeNull()
    expect(cardDescription(undefined)).toBeNull()
    expect(cardDescription('')).toBeNull()
    expect(cardDescription('   \n  ')).toBeNull()
  })

  it('keeps a short description that is entirely capitals', () => {
    expect(cardDescription('  HUGO AWARD WINNER  ')).toBe('HUGO AWARD WINNER')
  })

  it('collapses newlines and repeated spaces', () => {
    expect(cardDescription('Line one\n\nLine   two')).toBe('Line one Line two')
  })

  it('keeps the original when stripping would leave too little text', () => {
    const text = 'HUGO AWARD WINNER A tale.'
    expect(cardDescription(text)).toBe(text)
  })
})
