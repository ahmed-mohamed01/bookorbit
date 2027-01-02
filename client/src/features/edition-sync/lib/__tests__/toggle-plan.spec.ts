import { describe, expect, it } from 'vitest'
import { editionSyncState, readAloudSync } from '@/features/book/lib/__tests__/sync-fixtures'
import { editionSyncToggleKind, editionSyncToggleValue, readAlongEditions, readAlongSyncCount } from '../toggle-plan'

const aligned = readAloudSync({ source: 'alignment' })
const unlinked = readAloudSync({ state: 'unavailable', unavailableReason: 'no_media_overlay_epub', source: null })

describe('edition sync toggle plan', () => {
  it.each([
    ['a read-along beside audio, whatever edition sync says', { readAlongCount: 2, editionSyncVisible: true }, 'readAlong'],
    ['a book edition sync covers', { editionSyncVisible: true }, 'index'],
    ['saved timings without edition sync', { sync: aligned }, 'alignment'],
    ['outdated timings', { sync: readAloudSync({ source: 'alignment', state: 'unavailable', unavailableReason: 'source_changed' }) }, 'alignment'],
    ['timings switched off', { sync: readAloudSync({ source: 'alignment', state: 'disabled', mode: 'disabled' }) }, 'alignment'],
    [
      'saved timings on a book edition sync does not cover',
      { editionSyncVisible: true, state: editionSyncState({}, { eligible: false }), sync: aligned },
      'alignment',
    ],
    ['nothing to sync', {}, 'none'],
    ['edition sync not loaded yet', { editionSyncVisible: true, state: null }, 'none'],
  ] as const)('%s', (_, input, kind) => {
    expect(editionSyncToggleKind({ readAlongCount: null, editionSyncVisible: false, state: editionSyncState(), sync: unlinked, ...input })).toBe(kind)
  })

  it('read-along and aligned books mirror the read-aloud sync mode', () => {
    for (const kind of ['readAlong', 'alignment'] as const) {
      expect(editionSyncToggleValue(kind, null, readAloudSync({ mode: 'auto' }), true)).toBe(true)
      expect(editionSyncToggleValue(kind, null, readAloudSync({ mode: 'disabled', state: 'disabled' }), true)).toBe(false)
    }
  })

  it('index books follow the edition sync choice and the read-aloud mode', () => {
    const on = editionSyncState({}, { syncEnabled: true })
    expect(editionSyncToggleValue('index', on, unlinked, true)).toBe(true)
    expect(editionSyncToggleValue('index', on, readAloudSync({ mode: 'disabled', state: 'disabled' }), true)).toBe(false)
    expect(editionSyncToggleValue('index', editionSyncState({}, { syncEnabled: false }), unlinked, true)).toBe(false)
  })

  it('a book that syncs now never reads as off, but an unchecked answer proves nothing', () => {
    const off = editionSyncState({}, { syncEnabled: false, effectiveReason: 'not_selected' })
    expect(editionSyncToggleValue('index', off, aligned, true)).toBe(true)
    expect(editionSyncToggleValue('index', off, aligned, false)).toBe(false)
  })

  describe('read-along editions from the book files', () => {
    const epub = { id: 1, format: 'epub', role: 'primary', sizeBytes: 1, mediaOverlay: null }
    const audio = { id: 2, format: 'mp3', role: 'content', sizeBytes: 1, mediaOverlay: null }
    const readAlong = (id: number) => ({ id, format: 'epub', role: 'content', sizeBytes: 1, mediaOverlay: { available: true } })

    it.each([
      ['read-along + audio + epub', [epub, audio, readAlong(3)], 3],
      ['read-along + audio', [audio, readAlong(3)], 2],
      ['read-along + plain epub', [epub, readAlong(3)], 2],
      ['two read-along copies', [readAlong(3), readAlong(4)], 2],
      ['read-along alone', [readAlong(3)], null],
      ['epub + audio, no read-along', [epub, audio], null],
    ])('%s', (_, files, count) => {
      expect(readAlongSyncCount(readAlongEditions(files as never))).toBe(count)
    })
  })
})
