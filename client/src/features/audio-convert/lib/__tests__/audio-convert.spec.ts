import { describe, expect, it } from 'vitest'

import { isAlreadyM4b, isJobFinished } from '../audio-convert'

describe('isJobFinished', () => {
  it('counts cancelled jobs as finished', () => {
    expect(isJobFinished({ status: 'cancelled' })).toBe(true)
    expect(isJobFinished({ status: 'success' })).toBe(true)
    expect(isJobFinished({ status: 'waiting' })).toBe(false)
  })
})

describe('isAlreadyM4b', () => {
  it('is true for one M4B or M4A content file and false for MP3s or several files', () => {
    expect(
      isAlreadyM4b([
        { format: 'M4B', role: 'primary' },
        { format: 'jpg', role: 'cover' },
      ]),
    ).toBe(true)
    expect(isAlreadyM4b([{ format: 'm4a', role: 'content' }])).toBe(true)
    expect(isAlreadyM4b([{ format: 'mp3', role: 'content' }])).toBe(false)
    expect(
      isAlreadyM4b([
        { format: 'm4b', role: 'content' },
        { format: 'm4b', role: 'content' },
      ]),
    ).toBe(false)
    expect(isAlreadyM4b([{ format: 'epub', role: 'primary' }])).toBe(false)
  })
})
