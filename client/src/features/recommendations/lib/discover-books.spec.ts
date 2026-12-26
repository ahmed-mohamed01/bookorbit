import { describe, expect, it } from 'vitest'
import { bookState, canDismiss, httpsCoverUrl, sharedFormats, refreshVisibleAnswer, restoreBooks, sectionCounts } from './discover-books'
import { discoverRequestPlan, requestCandidate, requestLanguage } from './discover-request'
import { absent, browseAnswer, pick, response, shelf } from '../__tests__/fixtures'

describe('Discover presentation and request inputs', () => {
  it('combines annotations for the same work across shelves', () => {
    const book = pick('A')
    const sections = [shelf('personal', [book]), shelf('award:hugo', [{ ...book, audiobook: { ...absent, ownedBookId: 6 } }], 'award')]
    expect(sharedFormats(sections).get('A')).toMatchObject({ audiobook: { ownedBookId: 6 } })
  })

  it('counts works once by their strongest status and limits dismissal to available personal picks', () => {
    const book = pick('A')
    const requested = pick('B', {
      ebook: { ...absent, requestId: 4, requestStatus: 'pending' },
      audiobook: { ...absent, requestId: 5, requestStatus: 'pending' },
    })
    const owned = { ...requested, ebook: { ...absent, ownedBookId: 6 } }
    const row = shelf('personal', [book, requested, owned])
    expect(sectionCounts(row.items)).toEqual({ all: 3, owned: 1, requested: 1, available: 1 })
    expect(bookState(owned)).toBe('owned')
    expect(canDismiss(row, owned)).toBe(false)
    expect(canDismiss(row, requested)).toBe(false)
    expect(canDismiss(row, book)).toBe(true)
    expect(canDismiss(shelf('award', [book], 'award'), book)).toBe(false)
  })

  it.each(['http://book.test/cover', '/cover', 'data:image/png,', 'javascript:alert(1)', 'https://name:secret@book.test/cover', null])(
    'rejects %s as a cover source',
    (value) => expect(httpsCoverUrl(value)).toBeNull(),
  )

  it('keeps Request available for an unrequested or settled format and uses the existing pair planner', () => {
    const ebook = { ...absent, requestId: 5, requestStatus: 'pending' } as const
    const partial = pick('A', { ebook })
    const settled = pick('B', { ebook, audiobook: { ...absent, requestId: 4, requestStatus: 'cancelled' } })
    for (const book of [partial, settled]) {
      expect(bookState(book)).toBe('available')
      expect(discoverRequestPlan(book)).toEqual({ kind: 'pair', actionable: ['audiobook'] })
      expect(canDismiss(shelf('personal', [book]), book)).toBe(false)
    }
  })

  it('resizes only final Apple cover filenames and preserves the original URL in requests', () => {
    const original = 'https://is1-ssl.mzstatic.com/image/thumb/10000x10000bb.jpg?token=1#cover'
    expect(httpsCoverUrl(original, true)).toBe('https://is1-ssl.mzstatic.com/image/thumb/400x600bb.jpg?token=1#cover')
    expect(requestCandidate(pick('A', { coverUrl: original })).coverUrl).toBe(original)
    for (const url of [
      'https://mzstatic.com.other.test/10000x10000bb.jpg',
      'https://notmzstatic.com/10000x10000bb.jpg',
      'https://mzstatic.com/10000x10000bb.jpg/cropped.png',
      'https://mzstatic.com/image?file=10000x10000bb.jpg',
      'https://mzstatic.com/image/10000x10000ab.jpg',
    ])
      expect(httpsCoverUrl(url, true)).toBe(url)
  })

  it('adapts language names and codes and uses the existing plan for a missing format', () => {
    expect(requestLanguage(pick('A', { language: 'english' }))).toBe('en')
    expect(requestLanguage(pick('A', { language: 'en' }))).toBe('en')
    expect(requestLanguage(pick('A', { language: 'Spanish' }))).toBe('es')
    expect(requestLanguage(pick('A'))).toBeNull()
    expect(requestCandidate(pick('A', { coverUrl: 'https://book.test/cover', subtitle: 'Sub' }))).toMatchObject({
      coverUrl: 'https://book.test/cover',
      subtitle: 'Sub',
    })
    expect(discoverRequestPlan(pick('A', { audiobook: { ...absent, ownedBookId: 17 } }))).toEqual({
      kind: 'single',
      mediaKind: 'ebook',
      joinBookId: 17,
      state: 'new',
    })
    expect(discoverRequestPlan(pick('A'))).toEqual({ kind: 'pair', actionable: ['ebook', 'audiobook'] })
  })

  it('keeps displayed order and reason while a quiet refresh updates formats', () => {
    const a = pick('A', { reason: { kind: 'seeds', seedTitle: 'Seed', otherSeedCount: 2 } })
    const b = pick('B')
    const old = response([shelf('old', [a, b])])
    const fresh = response([shelf('new', [b, pick('A', { ebook: { ...absent, ownedBookId: 9 } })])])
    expect(refreshVisibleAnswer(browseAnswer(old), browseAnswer(fresh)).pinned).toMatchObject([
      shelf('old', [{ ...a, ebook: { ...absent, ownedBookId: 9 } }, b]),
    ])
  })

  it('removes books and seed reasons hidden by current content filters', () => {
    const a = pick('A', {
      reason: { kind: 'seeds', seedTitle: 'Private', otherSeedCount: 0 },
      signals: [{ kind: 'seeds', seedTitle: 'Private', otherSeedCount: 0 }],
    })
    const old = response([shelf('old', [a, pick('B')])], { restricted: true })
    const fresh = response([shelf('old', [pick('A')])], { restricted: true })
    expect(refreshVisibleAnswer(browseAnswer(old), browseAnswer(fresh)).pinned[0]?.items).toEqual([pick('A', { signals: [] })])
  })

  it('restores a dismissed work at its old position, including if the server omitted its entire shelf', () => {
    const a = pick('A')
    const b = pick('B')
    const c = pick('C')
    const before = response([shelf('kept', [a, b, c]), shelf('omitted', [b])])
    const after = response([shelf('kept', [a, c])])
    expect(restoreBooks(after, before, ({ workKey }) => workKey === 'B')).toEqual(before)
  })
})
