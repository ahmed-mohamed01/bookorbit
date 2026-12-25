import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { BookCard } from '@bookorbit/types'

const state = vi.hoisted(() => ({
  user: null as unknown as { value: { id: number; settings: Record<string, unknown> } | null },
  isDemo: null as unknown as { value: boolean },
  api: vi.fn<(url: string, init: RequestInit) => Promise<Partial<Response>>>(),
}))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ isDemoRestrictedAccount: state.isDemo }) }))
vi.mock('@/lib/api', () => ({ api: state.api }))

const KEY = 'bookorbit:dashboard:shelf-covers'
const syncing = { dashboardShelfConfig: { syncAcrossSessions: true } }

async function load() {
  vi.resetModules()
  return (await import('../useShelfCovers')).useShelfCovers()
}

const file = (format: string) => ({ id: 1, format, role: 'content', sizeBytes: 1 }) as BookCard['files'][number]
const both = { files: [file('epub'), file('m4b')] }

describe('useShelfCovers', () => {
  beforeEach(() => {
    localStorage.clear()
    state.user = ref({ id: 1, settings: {} })
    state.isDemo = ref(false)
    state.api.mockReset().mockResolvedValue({ ok: true })
  })

  it('leaves the cover to each library until told otherwise, and for a value it does not know', async () => {
    expect((await load()).coverKindOf(both)).toBeNull()
    localStorage.setItem(KEY, 'vinyl')
    expect((await load()).shelfCovers.value).toBe('library')
  })

  it('keeps the choice in this browser while shelves are not synced', async () => {
    const covers = await load()
    await covers.saveShelfCovers('audiobook', false)

    expect(covers.coverKindOf(both)).toBe('audiobook')
    expect(covers.coverKindOf({ files: [file('m4b')] })).toBeNull()
    expect(covers.coverKindOf({ files: [file('epub')] })).toBeNull()
    expect(state.api).not.toHaveBeenCalled()
    expect((await load()).shelfCovers.value).toBe('audiobook')
  })

  it('keeps the choice with the account while shelves are synced', async () => {
    localStorage.setItem(KEY, 'ebook')
    state.user.value = { id: 1, settings: syncing }
    const covers = await load()
    expect(covers.shelfCovers.value).toBe('library')

    await covers.saveShelfCovers('audiobook', true)

    expect(JSON.parse(state.api.mock.calls[0]![1].body as string)).toEqual({ settings: { dashboardShelfCovers: 'audiobook' } })
    expect(covers.shelfCovers.value).toBe('audiobook')
    expect(localStorage.getItem(KEY)).toBe('ebook')
  })

  it('keeps the old choice when the account cannot be saved', async () => {
    state.user.value = { id: 1, settings: syncing }
    state.api.mockResolvedValue({ ok: false, status: 500 })
    const covers = await load()

    await expect(covers.saveShelfCovers('audiobook', true)).rejects.toThrow('500')
    expect(covers.shelfCovers.value).toBe('library')
  })

  it('stops the save when another account signs in meanwhile', async () => {
    state.user.value = { id: 1, settings: syncing }
    const other = { id: 2, settings: syncing }
    state.api.mockImplementation(async () => {
      state.user.value = other
      return { ok: true }
    })

    await expect((await load()).saveShelfCovers('audiobook', true)).rejects.toThrow('account changed')
    expect(state.user.value).toEqual(other)
  })

  it('still counts as unsaved when the browser refuses to store it', async () => {
    const covers = await load()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })

    await expect(covers.saveShelfCovers('audiobook', false)).rejects.toThrow('full')
    full.mockRestore()
    expect(covers.shelfCovers.value).toBe('library')
  })

  it('never writes to a demo account', async () => {
    state.isDemo.value = true
    const covers = await load()
    await covers.saveShelfCovers('ebook', true)

    expect(state.api).not.toHaveBeenCalled()
    expect(covers.shelfCovers.value).toBe('ebook')
  })
})
