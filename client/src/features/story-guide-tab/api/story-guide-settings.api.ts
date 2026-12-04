import type { ForkStoryGuideSettings } from '@bookorbit/types'
import { api } from '@/lib/api'

const PATH = '/api/v1/app-settings/story-guide'

async function request(init?: RequestInit): Promise<ForkStoryGuideSettings> {
  const response = await api(PATH, init)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json() as Promise<ForkStoryGuideSettings>
}

export function fetchStoryGuideSettings(): Promise<ForkStoryGuideSettings> {
  return request()
}

export function updateStoryGuideSettings(settings: ForkStoryGuideSettings): Promise<ForkStoryGuideSettings> {
  return request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) })
}
