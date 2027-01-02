import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => vi.fn<(url: string) => Promise<unknown>>())
vi.mock('@/lib/api', () => ({ api: apiMock, getAccessToken: () => null }))

import { loadMediaOverlayPlaylist } from '../media-overlay/lib/media-overlay-playlist'
import { openStreamingEpub } from './foliate-loader'

describe('openStreamingEpub', () => {
  beforeEach(() => {
    apiMock.mockReset().mockImplementation(async () => ({ ok: true, json: async () => ({ resources: [], items: [] }) }))
    vi.stubGlobal(
      'makeStreamingBook',
      vi.fn<() => Promise<unknown>>(async () => ({})),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reads the narration again on each open, so a rebuilt read-along is picked up', async () => {
    const playlistCalls = () => apiMock.mock.calls.filter(([url]) => url.includes('/media-overlay')).length
    await openStreamingEpub(1, 2)
    await loadMediaOverlayPlaylist(1, 2)
    await loadMediaOverlayPlaylist(1, 2)
    expect(playlistCalls()).toBe(1)

    await openStreamingEpub(1, 2)
    await loadMediaOverlayPlaylist(1, 2)
    expect(playlistCalls()).toBe(2)
  })

  it('fails when the book information cannot be read', async () => {
    apiMock.mockResolvedValue({ ok: false, status: 404 })
    await expect(openStreamingEpub(1, 2)).rejects.toThrow('404')
  })
})
