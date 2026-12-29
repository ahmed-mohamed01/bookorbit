// Fork: the critic sites Discover reads reviews from. Admin only.
import type { DiscoverCriticSettings } from '@bookorbit/types'

import { apiJson, jsonBody } from '@/lib/api-json'

const SETTINGS = '/api/v1/recommendations/critic-sites/settings'

export type CriticSite = 'kirkus' | 'bookmarks'

export function fetchCriticSettings(): Promise<DiscoverCriticSettings> {
  return apiJson(SETTINGS, undefined, 'discoverCritics.loadFailed')
}

export function saveCriticSite(site: CriticSite, enabled: boolean): Promise<DiscoverCriticSettings> {
  return apiJson(SETTINGS, jsonBody('PUT', { site, enabled }), 'discoverCritics.saveFailed')
}
