import { describe, expect, it } from 'vitest'
import type { DiscoverCriticReview, DiscoverOpinionsResponse } from '@bookorbit/types'
import { mergeCriticReviews } from './useCriticReviewRecheck'

const review = (source: DiscoverCriticReview['source'], tone: DiscoverCriticReview['tone']): DiscoverCriticReview => ({
  source,
  title: 'Spindles in Fog',
  url: `https://${source}.test/spindles`,
  stars: null,
  publishedAt: '',
  tone,
})

describe('mergeCriticReviews', () => {
  it('takes only the critic sites from a recheck and keeps the summary, the other sources and their states', () => {
    const shown: DiscoverOpinionsResponse = {
      audible: null,
      critics: [review('guardian', 'mixed')],
      criticTone: { positive: 0, mixed: 1, negative: 0 },
      summary: null,
      summaryState: 'deferred',
      goodreads: 'queued',
      hardcover: 'queued',
      criticReviews: 'queued',
      siteRatings: [{ source: 'hardcover', rating: 4, count: 9 }],
    }
    const recheck: DiscoverOpinionsResponse = {
      audible: null,
      critics: [review('kirkus', 'positive')],
      criticTone: null,
      summary: null,
      summaryState: 'nothing',
      criticReviewsComplete: true,
    }
    expect(mergeCriticReviews(shown, recheck)).toEqual({
      ...shown,
      critics: [review('guardian', 'mixed'), review('kirkus', 'positive')],
      criticTone: { positive: 1, mixed: 1, negative: 0 },
      criticReviews: undefined,
      criticReviewsComplete: true,
    })
  })
})
