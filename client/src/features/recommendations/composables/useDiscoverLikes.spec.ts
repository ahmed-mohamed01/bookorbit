import type { DiscoverItem } from '@bookorbit/types'
import { shallowRef } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  toast: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
}))
const user = shallowRef<{ id: number } | null>({ id: 1 })

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('vue-sonner', () => ({ toast: Object.assign(mocks.toast, { error: mocks.error }) }))

import { useDiscoverLikes } from './useDiscoverLikes'

const workKey = 'a'.repeat(32)
const book = { workKey, title: 'Nova', authors: ['Samuel Delany'], seriesName: null, audibleId: 'B00ABC1234' } as unknown as DiscoverItem

describe('useDiscoverLikes', () => {
  beforeEach(() => {
    mocks.api.mockReset()
    user.value = { id: Math.random() }
  })

  it('likes a book with its title and authors, then undoes it by its work key', async () => {
    mocks.api.mockResolvedValue(new Response(JSON.stringify({ workKey }), { status: 201 }))
    const { isLiked, toggleLike } = useDiscoverLikes()
    expect(isLiked(book)).toBe(false)
    await toggleLike(book)
    expect(isLiked(book)).toBe(true)
    const [path, init] = mocks.api.mock.calls[0]
    expect(path).toBe('/api/v1/recommendations/likes')
    expect(JSON.parse(String(init?.body))).toEqual({ title: 'Nova', authors: ['Samuel Delany'], audibleId: 'B00ABC1234' })
    mocks.api.mockResolvedValue(new Response(null, { status: 204 }))
    await toggleLike(book)
    expect(isLiked(book)).toBe(false)
    expect(mocks.api.mock.calls[1]).toEqual([`/api/v1/recommendations/likes/${workKey}`, { method: 'DELETE' }])
  })

  it('starts from the server flag and puts it back when saving fails', async () => {
    mocks.api.mockResolvedValue(new Response(null, { status: 500 }))
    const { isLiked, toggleLike } = useDiscoverLikes()
    const liked = { ...book, liked: true }
    expect(isLiked(liked)).toBe(true)
    await toggleLike(liked)
    expect(isLiked(liked)).toBe(true)
    expect(mocks.error).toHaveBeenCalledOnce()
  })
})
