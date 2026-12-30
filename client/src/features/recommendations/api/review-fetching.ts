import type { DiscoverReviewFetching, DiscoverReviewFetchingUpdate } from '@bookorbit/types'

import { api } from '@/lib/api'
import { apiError, jsonBody } from '@/lib/api-json'

const SETTINGS = '/api/v1/recommendations/review-fetching'

async function request(init: RequestInit | undefined, failure: string): Promise<DiscoverReviewFetching> {
  const response = await api(SETTINGS, init)
  if (!response.ok) throw await apiError(response, failure)

  return (await response.json()) as DiscoverReviewFetching
}

export function fetchReviewFetching(): Promise<DiscoverReviewFetching> {
  return request(undefined, 'discoverReviewFetching.loadFailed')
}

export function saveReviewFetching(change: DiscoverReviewFetchingUpdate): Promise<DiscoverReviewFetching> {
  return request(jsonBody('PUT', change), 'discoverReviewFetching.saveFailed')
}
