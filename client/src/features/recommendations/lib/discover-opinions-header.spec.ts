import { describe, expect, it } from 'vitest'
import { opinionsHeader, readerCounts } from './discover-opinions-header'

const readers = { positive: 64, mixed: 23, negative: 13, count: 37, counts: { positive: 24, mixed: 8, negative: 5 } }

describe('readerCounts', () => {
  it('uses the counts the server sent when they add up to the total', () => {
    expect(readerCounts(readers)).toEqual({ positive: 24, mixed: 8, negative: 5 })
  })

  it('works counts out from the shares for an older server, adding to the total', () => {
    const { counts: _counts, ...older } = readers
    expect(readerCounts(older)).toEqual({ positive: 24, mixed: 8, negative: 5 })
    expect(readerCounts({ positive: 86, mixed: 9, negative: 5, count: 5800 })).toEqual({ positive: 4988, mixed: 522, negative: 290 })
  })

  it('ignores counts that are not whole numbers or do not add up', () => {
    expect(readerCounts({ ...readers, counts: { positive: 1, mixed: 1, negative: 1 } })).toEqual({ positive: 24, mixed: 8, negative: 5 })
    expect(readerCounts({ ...readers, counts: { positive: 23.5, mixed: 8.5, negative: 5 } })).toEqual({ positive: 24, mixed: 8, negative: 5 })
  })
})

describe('opinionsHeader', () => {
  const none = { rating: null, ratingCount: null, readers: null, criticTone: null, criticCount: 0 }

  it('adds listeners by stars and critics by tone into one split, with the listener average first', () => {
    const header = opinionsHeader({ rating: 4.4, ratingCount: 40, readers, criticTone: { positive: 1, mixed: 1, negative: 0 }, criticCount: 2 })
    expect(header).toEqual({
      rating: 4.4,
      positivePercent: 64,
      total: 39,
      counts: { positive: 25, mixed: 9, negative: 5 },
      ratings: 37,
      toned: 2,
      listeners: { rating: 4.4, positivePercent: 64, count: 37 },
      critics: { counts: { positive: 1, mixed: 1, negative: 0 }, total: 2 },
    })
  })

  it('leads with the share positive when there is no star rating, only critics', () => {
    const header = opinionsHeader({ ...none, criticTone: { positive: 2, mixed: 1, negative: 0 }, criticCount: 3 })
    expect(header).toMatchObject({ rating: null, positivePercent: 67, total: 3, ratings: 0, toned: 3, listeners: null })
    expect(header?.critics).toEqual({ counts: { positive: 2, mixed: 1, negative: 0 }, total: 3 })
  })

  it('counts critics not yet labelled on their line but not in the split', () => {
    const header = opinionsHeader({ ...none, rating: 4.4, ratingCount: 37, readers, criticCount: 2 })
    expect(header).toMatchObject({ total: 37, positivePercent: 65, critics: { counts: null, total: 2 } })
  })

  it('keeps a listener line from the rating alone when the spread is missing', () => {
    const header = opinionsHeader({ ...none, rating: 4.2, ratingCount: 120 })
    expect(header).toMatchObject({ rating: 4.2, positivePercent: null, total: 0, listeners: { rating: 4.2, positivePercent: null, count: 120 } })
    expect(header?.critics).toBeNull()
  })

  it('treats an all-zero critic tone count as unlabelled and gives nothing without any source', () => {
    expect(opinionsHeader({ ...none, criticTone: { positive: 0, mixed: 0, negative: 0 }, criticCount: 1 })?.critics).toEqual({
      counts: null,
      total: 1,
    })
    expect(opinionsHeader(none)).toBeNull()
  })
})
