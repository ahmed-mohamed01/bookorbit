import {
  DEFAULT_DISCOVERY_CONFIG,
  type AiSettings,
  type DiscoverCriticSettings,
  type DiscoverMatchModels,
  type DiscoverTasteRanking,
} from '@bookorbit/types'
import type { WebListsSettings, WebListsStatus } from '../api/web-lists'
import { REVIEW_FETCHING_FIXTURE } from '../components/review-fetching.fixture'

export const PAGE_CONFIG = DEFAULT_DISCOVERY_CONFIG
export const PAGE_TASTE: DiscoverTasteRanking = { enabled: false, connectionId: null, model: null }
export const PAGE_MODELS: DiscoverMatchModels = {
  suggested: { connectionId: 7, model: 'qwen/qwen3-embedding-8b' },
  connections: [
    { id: 7, name: 'OpenRouter', models: ['qwen/qwen3-embedding-8b', 'qwen/qwen3-embedding-4b'] },
    { id: 8, name: 'Local AI', models: null },
  ],
}
export const PAGE_CRITICS: DiscoverCriticSettings = { kirkus: false, bookmarks: false, offReason: {}, searchReady: true }
export const PAGE_REVIEWS = REVIEW_FETCHING_FIXTURE
export const PAGE_WEB: WebListsSettings = {
  enabled: true,
  searchUrl: 'http://192.168.1.10:8082',
  modelUrl: null,
  model: '',
  localJobs: [],
  localTimeoutSeconds: 60,
  collider: false,
}
export const PAGE_STATUS: WebListsStatus = { running: false, nextRunAt: null, last: null }
export const PAGE_AI = {
  slots: { fast: { connectionId: 7, model: 'test-fast' } },
  features: [{ id: 'discover-opinions', settings: { enabled: true } }],
} as unknown as AiSettings
