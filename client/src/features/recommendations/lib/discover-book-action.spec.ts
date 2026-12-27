import { describe, expect, it } from 'vitest'
import { absent, pick } from '../__tests__/fixtures'
import { discoverBookAction } from './discover-book-action'

const requested = { ...absent, requestId: 4, requestStatus: 'pending' as const }

describe('discoverBookAction', () => {
  it('opens an owned edition before considering requests or permission', () => {
    const ebook = { ...requested, ownedBookId: 7 }
    const audiobook = { ...requested, ownedBookId: 8 }
    expect(discoverBookAction(pick('Nova', { ebook, audiobook }), false)).toEqual({ kind: 'open', bookId: 7 })
    expect(discoverBookAction(pick('Nova', { ebook: requested, audiobook }), false)).toEqual({ kind: 'open', bookId: 8 })
  })

  it('shows Requested for two active requests even without request permission', () => {
    const book = pick('Nova', { ebook: requested, audiobook: requested })
    expect(discoverBookAction(book, false)).toEqual({ kind: 'requested' })
  })

  it('offers the remaining format only when requesting is allowed', () => {
    const ebookRequested = pick('Nova', { ebook: requested })
    expect(discoverBookAction(ebookRequested, false)).toBeNull()
    expect(discoverBookAction(ebookRequested, true)).toEqual({ kind: 'request', labelKey: 'recommendations.requestAudiobook' })
    expect(discoverBookAction(pick('Nova', { audiobook: requested }), true)).toEqual({
      kind: 'request',
      labelKey: 'recommendations.requestEbook',
    })
    expect(discoverBookAction(pick('Nova'), true)).toEqual({ kind: 'request', labelKey: 'recommendations.requestBook' })
  })

  it('treats settled format requests as available', () => {
    const book = pick('Nova', { ebook: { ...requested, requestStatus: 'rejected' }, audiobook: requested })
    expect(discoverBookAction(book, true)).toEqual({ kind: 'request', labelKey: 'recommendations.requestEbook' })
  })
})
