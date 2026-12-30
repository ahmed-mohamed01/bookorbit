import type { ForkStoryGuideSeries } from '@bookorbit/types'
import { describe, expect, it } from 'vitest'
import { causeInfo, evidenceInfo, factInfo, followsLine, originPlace, seriesLine } from './story-guide-series'
import { end } from './story-guide.test-fixture'

const origin = (book: number, chapter = 'ch. 3') => ({ book, chapter, at: end(0) })
const seeded: ForkStoryGuideSeries = { v: 1, position: 10, index: '10', role: 'main', prev: 'previous-text-key' }

describe('Story Guide series marks', () => {
  it('keeps the given book number and accommodates chapter labels', () => {
    expect(originPlace(origin(2))).toBe('Book 2, chapter 3')
    expect(originPlace(origin(2.5, 'Chapter 3'))).toBe('Book 2.5, chapter 3')
    expect(originPlace(origin(2, '50'))).toBe('Book 2, chapter 50')
    expect(originPlace(origin(2, 'The Crossing'))).toBe('Book 2, The Crossing')
    expect(factInfo({ origin: origin(2) })).toEqual({ first: { label: 'Book 2, chapter 3', origin: origin(2) } })
    expect(factInfo({ text: 'Rope scar', origin: origin(2) })).toEqual({
      fact: 'Rope scar',
      first: { label: 'Book 2, chapter 3', origin: origin(2) },
    })
    expect(factInfo({ text: 'Rope scar' })).toBeUndefined()
  })

  it.each([
    { books: [2], count: 1, expected: ['Book 2, chapter 3'] },
    { books: [2, 3], count: 2, expected: ['Book 2, chapter 3', 'Book 3, chapter 3'] },
    { books: [4, 5], count: 4, expected: ['Book 4, chapter 3', 'Book 5, chapter 3', 'and 2 more'] },
    { books: [3, 3], count: 3, expected: ['Book 3, chapter 3', 'and 2 more'] },
    { books: [], count: 2, expected: ['2 times'] },
  ])('lists where $books repeat the fact with count $count', ({ books, count, expected }) => {
    const seen = { first: origin(1), latest: books.map((book) => origin(book)), count }
    const info = factInfo({ origin: origin(2), seen })
    expect(info?.first).toEqual({ label: 'Book 1, chapter 3', origin: origin(1) })
    expect(info?.again?.map(({ label }) => label)).toEqual(expected)
  })

  it('keeps the first origin of a repeated place and none on counts', () => {
    const seen = { first: origin(1), latest: [origin(3, 'ch. 3'), { ...origin(3), at: end(9) }], count: 3 }
    expect(factInfo({ seen })?.again).toEqual([{ label: 'Book 3, chapter 3', origin: origin(3) }, { label: 'and 2 more' }])
  })

  it('explains shaping events, retaining whatever location the reference supplies', () => {
    expect(causeInfo({ id: 1, text: 'The gate fell.', origin: origin(2) })).toEqual({
      text: 'The gate fell.',
      where: { label: 'Book 2, chapter 3', origin: origin(2) },
    })
    expect(causeInfo({ id: 1, text: 'The gate fell.', book: 2 })).toEqual({ text: 'The gate fell.', where: { label: 'Book 2' } })
    expect(causeInfo({ id: 1, text: 'The gate fell.' })).toEqual({ text: 'The gate fell.' })
    expect(factInfo({ cause: { id: 1, text: 'The gate fell.', book: 2 } })).toEqual({ cause: { text: 'The gate fell.', where: { label: 'Book 2' } } })
  })

  it('labels evidence using current chapters or carried origins and cuts by through', () => {
    const carried = origin(2, 'The Crossing')
    const point = {
      text: 'Pevin trusts Isti.',
      evidence: [
        { text: 'Pevin left Isti a key.', through: end(3), origin: carried },
        { text: 'Pevin asked Isti to wait.', through: end(4) },
        { text: 'Pevin gave Isti the map.', through: end(6), origin: carried },
      ],
    }
    expect(
      evidenceInfo(
        point,
        ({ s }) => s < 3,
        () => 'The Flood',
      ),
    ).toBeUndefined()
    expect(
      evidenceInfo(
        point,
        ({ s }) => s < 5,
        () => 'The Flood',
      ),
    ).toEqual({
      fact: point.text,
      evidence: [
        { text: 'Pevin left Isti a key.', where: { label: 'Book 2, The Crossing', origin: carried } },
        { text: 'Pevin asked Isti to wait.', where: { label: 'The Flood', through: end(4) } },
      ],
    })
  })

  it('formats an earlier thread with its book number', () => {
    expect(followsLine({ id: 1, text: 'The gate fell.', book: 2, origin: origin(2) })).toBe('follows: The gate fell. (Book 2)')
    expect(followsLine({ id: 1, text: 'The gate fell.', origin: origin(2) })).toBe('follows: The gate fell. (Book 2)')
  })

  it('summarizes seeding and bounded gaps', () => {
    expect(seriesLine(seeded)).toBe('Book 10 of a series, seeded from the previous built book')
    expect(seriesLine({ ...seeded, gaps: [9] })).toBe('Book 10 of a series, seeded from the previous built book; book 9 not built')
    expect(seriesLine({ ...seeded, gaps: [6, 7, 8, 9] })).toBe('Book 10 of a series, seeded from the previous built book; books 6 to 9 not built')
    expect(seriesLine({ ...seeded, gaps: [6, 7], gapThrough: 9 })).toBe(
      'Book 10 of a series, seeded from the previous built book; books 6 to 9 not built',
    )
    expect(seriesLine({ ...seeded, gapThrough: 9 })).toBe('Book 10 of a series, seeded from the previous built book; book 9 not built')
    expect(seriesLine({ ...seeded, position: 1, index: '1', prev: null })).toBe('Book 1 of a series')
  })

  it('omits absent metadata', () => {
    expect(factInfo({})).toBeUndefined()
    expect(causeInfo()).toBeUndefined()
    expect(followsLine()).toBeUndefined()
    expect(seriesLine()).toBeUndefined()
  })
})
