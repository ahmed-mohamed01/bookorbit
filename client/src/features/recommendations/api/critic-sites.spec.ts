import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api, NetworkError: class extends Error {} }))

import { fetchCriticSettings, saveCriticSite } from './critic-sites'

const url = '/api/v1/recommendations/critic-sites/settings'

describe('critic sites api', () => {
  beforeEach(() => api.mockReset().mockImplementation(() => Promise.resolve(Response.json({ kirkus: true }))))

  it('reads the settings and saves one site at a time', async () => {
    expect(await fetchCriticSettings()).toEqual({ kirkus: true })
    expect(await saveCriticSite('kirkus', true)).toEqual({ kirkus: true })
    expect(api.mock.calls.map(([path, init]) => [init?.method ?? 'GET', path])).toEqual([
      ['GET', url],
      ['PUT', url],
    ])
    expect(JSON.parse(String(api.mock.calls[1]![1]?.body))).toEqual({ site: 'kirkus', enabled: true })
  })

  it('throws when the server refuses', async () => {
    api.mockImplementation(() => Promise.resolve(Response.json({}, { status: 403 })))
    await expect(fetchCriticSettings()).rejects.toThrow('Could not load')
    await expect(saveCriticSite('kirkus', true)).rejects.toThrow('Could not save')
  })
})
