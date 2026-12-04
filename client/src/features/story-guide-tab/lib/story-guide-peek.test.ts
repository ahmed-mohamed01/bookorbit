import { describe, expect, it } from 'vitest'
import { isStoryGuideRoute, peekPlace, peekPlaceKey, storyGuidePeekNotice, storyGuidePeekRoute, storyGuideRoute } from './story-guide-peek'
import { end, quote } from './story-guide.test-fixture'

const target = { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/8!/4/2/1:0)', precision: 'exact' as const }

describe('story guide peek places', () => {
  it('sends the series position only for another book', () => {
    const open = quote(3, 'The door opened.', 40)
    expect(peekPlace({ book: 2, chapter: 'ch. 4', at: end(3), open }, 2)).toEqual({ s: 3, o: 40, q: 'The door opened.' })
    expect(peekPlace({ book: 1, chapter: 'ch. 4', at: end(3), open }, 2)).toEqual({ book: 1, s: 3, o: 40, q: 'The door opened.' })
    expect(peekPlace({ book: 1, chapter: 'ch. 4', at: end(5) }, 2)).toEqual({ book: 1, s: 5 })
  })

  it('opens a place without a landing at its section start, never at the quote that ends the unit', () => {
    const through = quote(3, 'the last words of the part', 900)
    expect(peekPlace({ book: 2, chapter: 'ch. 4', at: through }, 2)).toEqual({ s: 3 })
    expect(peekPlace({ book: 1, chapter: 'ch. 4', at: through }, 2)).toEqual({ book: 1, s: 3 })
  })

  it('keys a place by file and anchor', () => {
    expect(peekPlaceKey(12, { book: 1, s: 3, o: 40, q: 'x' })).toBe('12|1|3|40|x')
    expect(peekPlaceKey(12, { s: 3 })).not.toBe(peekPlaceKey(13, { s: 3 }))
  })
})

describe('story guide peek routes', () => {
  it('opens the reader in Peek mode at the target and names the place and guide', () => {
    expect(storyGuidePeekRoute(target, 'Book 1, chapter 23', 431)).toEqual({
      name: 'reader',
      params: { bookId: 430, fileId: 21 },
      query: { format: 'epub', mode: 'peek', cfi: target.cfi, from: 'story-guide', guide: '431', place: 'Book 1, chapter 23', precision: 'exact' },
    })
    expect(storyGuideRoute(431)).toEqual({ name: 'book-detail', params: { bookId: 431 }, query: { tab: 'story-guide' } })
  })

  it('reads the notice only while peeking from the guide', () => {
    const query = { mode: 'peek', from: 'story-guide', guide: '431', place: 'Book 1, chapter 23' }
    expect(storyGuidePeekNotice(query)).toEqual({ place: 'Book 1, chapter 23', guideBookId: 431, precision: 'exact' })
    expect(storyGuidePeekNotice({ ...query, mode: ['peek'], guide: ['431', '9'] })).toEqual({
      place: 'Book 1, chapter 23',
      guideBookId: 431,
      precision: 'exact',
    })
    expect(storyGuidePeekNotice({ ...query, precision: 'chapter' })).toMatchObject({ precision: 'chapter' })
    expect(storyGuidePeekNotice({ from: query.from, guide: query.guide, place: query.place })).toBeNull()
    expect(storyGuidePeekNotice({ ...query, from: 'annotations' })).toBeNull()
    expect(storyGuidePeekNotice({ ...query, guide: 'x' })).toBeNull()
    expect(storyGuidePeekNotice({ ...query, guide: '0' })).toBeNull()
    expect(storyGuidePeekNotice({ ...query, place: ' ' })).toBeNull()
  })

  it('recognises the guide tab the peek came from', () => {
    const guide = { name: 'book-detail', params: { bookId: '431' }, query: { tab: 'story-guide' } }
    expect(isStoryGuideRoute(guide, 431)).toBe(true)
    expect(isStoryGuideRoute(guide, 430)).toBe(false)
    expect(isStoryGuideRoute({ ...guide, query: { tab: 'files' } }, 431)).toBe(false)
    expect(isStoryGuideRoute({ ...guide, name: 'reader' }, 431)).toBe(false)
  })
})
