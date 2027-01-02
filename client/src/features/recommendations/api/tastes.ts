import type { DiscoverMatchModels, DiscoverMyReviewsSettings, DiscoverTaste, DiscoverTasteRanking, DiscoverTastesResponse } from '@bookorbit/types'
import { api } from '@/lib/api'
import { apiJson, jsonBody } from '@/lib/api-json'

const endpoint = '/api/v1/recommendations'

async function tasteRequest<T>(path: string, body?: object): Promise<T> {
  const response = await api(
    `${endpoint}/${path}`,
    body && { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  )
  if (!response.ok) throw new Error()
  return response.json()
}

export function fetchTastes() {
  return tasteRequest<DiscoverTastesResponse>('tastes')
}

export function saveTasteVisibility(id: string, hidden: boolean) {
  return tasteRequest<DiscoverTaste>(`tastes/${encodeURIComponent(id)}`, { hidden })
}

export function fetchMyReviews() {
  return tasteRequest<DiscoverMyReviewsSettings>('my-reviews')
}

export function saveMyReviews(enabled: boolean) {
  return tasteRequest<DiscoverMyReviewsSettings>('my-reviews', { enabled })
}

export async function markMyReviewsShown() {
  const response = await api(`${endpoint}/my-reviews/shown`, { method: 'POST' })
  if (!response.ok) throw new Error()
}

export function fetchTasteRanking() {
  return tasteRequest<DiscoverTasteRanking>('taste-ranking')
}

export function saveTasteRanking(settings: DiscoverTasteRanking) {
  return apiJson<DiscoverTasteRanking>(`${endpoint}/taste-ranking`, jsonBody('PUT', settings), 'discoverAi.toast.saveFailed')
}

/** The connections and models that can compare books, and the one BookOrbit suggests. */
export function fetchTasteRankingModels() {
  return apiJson<DiscoverMatchModels>(`${endpoint}/taste-ranking/models`, undefined, 'discoverAi.loadFailed')
}
