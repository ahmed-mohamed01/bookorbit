import { describe, expect, it } from 'vitest'
import type { DiscoverReaderReview, DiscoverSiteReview } from '@bookorbit/types'
import { pointTopic, reviewCards, sortReviews, verdict } from './discover-reviews'

const audible = (title: string, submittedAt: string, rating = 5, kind: DiscoverReaderReview['kind'] = 'helpful'): DiscoverReaderReview => ({
  source: 'audible',
  kind,
  title,
  body: title,
  rating,
  story: null,
  performance: null,
  submittedAt,
})
const site = (source: DiscoverSiteReview['source'], id: string, likes: number, rating = 5): DiscoverSiteReview => ({
  source,
  id,
  body: id,
  rating,
  likes,
})
const bodies = (cards: { body: string }[]) => cards.map(({ body }) => body)

describe('sortReviews', () => {
  const cards = reviewCards(
    [audible('a1', '2024-01-01'), audible('a2', '2025-01-01'), audible('a3', '2023-01-01', 2, 'critical')],
    [site('hardcover', 'h1', 1), site('hardcover', 'h2', 9), site('goodreads', 'g1', 4, 3)],
  )

  it('lets the sources take turns, each in its own order, most liked first', () => {
    expect(bodies(sortReviews(cards, 'helpful'))).toEqual(['a1', 'h2', 'g1', 'a2', 'h1', 'a3'])
  })

  it('puts dated reviews newest first and undated ones after them', () => {
    expect(bodies(sortReviews(cards, 'newest'))).toEqual(['a2', 'a1', 'a3', 'h2', 'g1', 'h1'])
  })

  it('keeps only critical reviews: three stars or fewer, or picked as critical', () => {
    expect(bodies(sortReviews(cards, 'critical'))).toEqual(['g1', 'a3'])
  })

  it('leaves an Audible-only list as the server sent it', () => {
    const only = [audible('one', ''), audible('two', '2024-01-01')]
    expect(bodies(sortReviews(reviewCards(only, []), 'helpful'))).toEqual(['one', 'two'])
  })
})

describe('pointTopic', () => {
  it.each([
    ['Plot and pacing: Slow, then fast.', 'Plot and pacing', 'Slow, then fast.'],
    ['Narration: Clear.', 'Narration', 'Clear.'],
    ['It works: mostly', null, 'It works: mostly'],
    ['Readers praise the prose.', null, 'Readers praise the prose.'],
    ['The story starts at 10:30 sharp', null, 'The story starts at 10:30 sharp'],
  ])('reads %s', (point, topic, text) => {
    expect(pointTopic(point)).toEqual({ topic, text })
  })
})

describe('verdict', () => {
  it.each([
    [{ positive: 91, mixed: 6, negative: 3 }, 'mostlyPositive'],
    [{ positive: 2, mixed: 0, negative: 0 }, 'positive'],
    [{ positive: 5, mixed: 3, negative: 4 }, 'mixed'],
    [{ positive: 1, mixed: 0, negative: 4 }, 'mostlyNegative'],
    [{ positive: 0, mixed: 0, negative: 0 }, null],
  ])('calls %o %s', (counts, expected) => {
    expect(verdict(counts)).toBe(expected)
  })
})
