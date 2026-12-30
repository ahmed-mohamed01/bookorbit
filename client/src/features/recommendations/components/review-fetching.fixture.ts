import type { DiscoverReviewFetching } from '@bookorbit/types'

export const REVIEW_FETCHING_FIXTURE: DiscoverReviewFetching = {
  settings: { goodreadsReviews: true, redditReadsPerMonth: null, redditBooksPerDay: 25 },
  goodreads: { enabled: true, on: true, booksWithReviews: 120, lastStop: null, off: false },
  reddit: {
    enabled: true,
    month: '2026-12',
    reads: 265,
    cap: 1000,
    defaultReads: 1000,
    reviewReads: 20,
    reviewCap: 700,
    readsKeptForOpens: 100,
    booksToday: 7,
    background: 'waiting',
    stopped: null,
  },
}
