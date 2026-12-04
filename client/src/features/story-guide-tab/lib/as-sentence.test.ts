import { describe, expect, it } from 'vitest'
import { asSentence } from './as-sentence'

describe('asSentence', () => {
  it('capitalises the first letter and adds a full stop', () => {
    expect(asSentence('captured Guard captain thrown into the throne room')).toBe('Captured Guard captain thrown into the throne room.')
  })

  it('keeps text that already ends a sentence', () => {
    expect(asSentence('He fled.')).toBe('He fled.')
    expect(asSentence('Who is she?')).toBe('Who is she?')
    expect(asSentence('“Run,” she said.”')).toBe('“Run,” she said.”')
    expect(asSentence('the end…')).toBe('The end…')
  })

  it('capitalises past an opening quote and leaves other scripts alone', () => {
    expect(asSentence('“run” was all he said')).toBe('“Run” was all he said.')
    expect(asSentence('42 dead at the gate')).toBe('42 dead at the gate.')
    expect(asSentence('彼は逃げた')).toBe('彼は逃げた')
  })

  it('trims and leaves empty text empty', () => {
    expect(asSentence('  quiet  ')).toBe('Quiet.')
    expect(asSentence('   ')).toBe('')
  })
})
