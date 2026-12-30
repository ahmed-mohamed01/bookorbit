// Fork: Discover's web lists and the AI behind them. Admin only.
import type { DiscoverWebListsRun } from '@bookorbit/types'

import { api } from '@/lib/api'

const BASE = '/api/v1/recommendations/web-lists'

export const LOCAL_AI_JOBS = ['reviews', 'lists', 'threads', 'feel'] as const
export type LocalAiJob = (typeof LOCAL_AI_JOBS)[number]

export interface WebListsSettings {
  enabled: boolean
  searchUrl: string | null
  modelUrl: string | null
  model: string
  localJobs: LocalAiJob[]
  localTimeoutSeconds: number
  collider: boolean
}

export interface WebListsStatus {
  /** Collider kept refusing, so the server leaves it alone until it is turned off and on again. */
  colliderBlocked?: boolean
  running: boolean
  nextRunAt: string | null
  last: DiscoverWebListsRun | null
}

/** A refused address comes back with the server's own words, which say what is wrong with it. */
async function checked(res: Response): Promise<Response> {
  if (res.ok) return res
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null
  throw new Error(res.status === 400 && typeof body?.message === 'string' ? body.message : '')
}

export async function fetchWebListsSettings(): Promise<WebListsSettings> {
  return (await checked(await api(`${BASE}/settings`))).json() as Promise<WebListsSettings>
}

export async function saveWebListsSettings(settings: WebListsSettings): Promise<WebListsSettings> {
  const { enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds, collider } = settings
  const body = JSON.stringify({ enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds, collider })
  const res = await api(`${BASE}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body })
  return (await checked(res)).json() as Promise<WebListsSettings>
}

export async function fetchWebListsStatus(): Promise<WebListsStatus> {
  return (await checked(await api(`${BASE}/status`))).json() as Promise<WebListsStatus>
}

export async function runWebLists(): Promise<{ started: boolean }> {
  return (await checked(await api(`${BASE}/run`, { method: 'POST' }))).json() as Promise<{ started: boolean }>
}
