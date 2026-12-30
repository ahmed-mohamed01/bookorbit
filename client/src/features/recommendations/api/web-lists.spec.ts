import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api }))

import { fetchWebListsSettings, fetchWebListsStatus, runWebLists, saveWebListsSettings } from './web-lists'

const settings = { enabled: true, searchUrl: null, modelUrl: null, model: 'qwen3:8b', localJobs: [], localTimeoutSeconds: 120, collider: true }

describe('web lists api', () => {
  beforeEach(() => api.mockReset().mockImplementation(() => Promise.resolve(Response.json({}))))

  it('calls the recommendations routes and sends only the fields it edits', async () => {
    await fetchWebListsSettings()
    await saveWebListsSettings({ ...settings, intervalHours: 24 } as typeof settings)
    await fetchWebListsStatus()
    await runWebLists()
    expect(api.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
      'GET /api/v1/recommendations/web-lists/settings',
      'PUT /api/v1/recommendations/web-lists/settings',
      'GET /api/v1/recommendations/web-lists/status',
      'POST /api/v1/recommendations/web-lists/run',
    ])
    expect(JSON.parse(String(api.mock.calls[1][1]?.body))).toEqual(settings)
  })

  it('passes on the server’s reason for a refused address', async () => {
    api.mockResolvedValue(Response.json({ message: 'Server URLs must be http or https' }, { status: 400 }))
    await expect(saveWebListsSettings(settings)).rejects.toThrow('Server URLs must be http or https')
  })
})
