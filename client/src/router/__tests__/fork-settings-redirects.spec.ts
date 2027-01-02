import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { routes } from '@/router'

/** Where the router ends up, without loading the page: guards see the address after its redirects. */
async function landing(from: string): Promise<string> {
  const router = createRouter({ history: createMemoryHistory(), routes })
  let path = ''
  router.beforeEach((to) => {
    path = to.fullPath
    return false
  })
  await router.push(from)
  return path
}

/** Old addresses are in bookmarks and in links that jobs of an older server stored. */
describe('fork settings addresses', () => {
  it.each([
    ['/settings/fork', '/settings/fork/edition-sync'],
    ['/settings/audiobookshelf', '/settings/fork/audiobookshelf'],
    ['/settings/audio-conversion', '/settings/fork/audio-conversion'],
    ['/settings/admin/monitored', '/settings/fork/watchlist'],
    ['/settings/admin/web-serials', '/settings/fork/web-serials'],
    ['/settings/fork-settings', '/settings/fork/lectern'],
  ])('sends %s to %s', async (from, to) => {
    expect(await landing(from)).toBe(to)
    expect(await landing(`${from}?book=7#part`)).toBe(`${to}?book=7#part`)
  })

  it.each([
    ['/settings/fork#fork-cover-thumbnails', '/settings/fork/general'],
    ['/settings/fork-settings#story-guide-settings-heading', '/settings/fork/story-guide'],
    ['/settings/fork-settings#fork-discover-ai', '/settings/fork/discovery'],
  ])('follows a section that has its own page now, %s', async (from, to) => {
    expect(await landing(from)).toBe(to)
  })

  it('sends the old Library Discovery address to the one page', async () => {
    expect(await landing('/settings/discovery')).toBe('/settings/fork/discovery')
  })

  it('opens Audiobookshelf only with its permission, as the menu does', () => {
    const { meta } = createRouter({ history: createMemoryHistory(), routes }).resolve('/settings/fork/audiobookshelf')
    expect(meta.requiredPermission).toBe('audiobookshelf_sync')
    expect(meta.permissionFallback).toBe('settings-account-profile')
  })

  it('opens the Discovery page for either admin permission', () => {
    const { name, meta } = createRouter({ history: createMemoryHistory(), routes }).resolve('/settings/fork/discovery')
    expect(name).toBe('settings-fork-discovery')
    expect(meta.requiredPermission).toEqual(['manage_metadata_config', 'manage_app_settings'])
    expect(meta.permissionFallback).toBe('settings-account-profile')
  })
})
