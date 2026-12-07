import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import type { StoryGuideStatus } from '@bookorbit/types'
import { useStoryGuideTabStatus } from './useStoryGuideTabStatus'

const { management, getStoryGuideStatus } = vi.hoisted(() => ({
  management: { status: { value: null as StoryGuideStatus | null }, reload: vi.fn<() => Promise<void>>() },
  getStoryGuideStatus: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => false }) }))
vi.mock('@/features/story-guide/composables/useStoryGuideStatus', async () => {
  const { ref } = await import('vue')
  const status = ref(management.status.value)
  management.status = status
  return { useStoryGuideStatus: () => management }
})
vi.mock('@/features/story-guide/api/story-guide.api', () => ({ getStoryGuideStatus }))

const base = { fileId: 3, textKey: 'key', canManage: false, build: { allowed: false, reason: 'off' }, guide: null, job: null }

describe('useStoryGuideTabStatus', () => {
  it("shows a non-builder the card's live status over the one-off reader read", async () => {
    const live = { ...base, textKey: 'live' } as StoryGuideStatus
    getStoryGuideStatus.mockResolvedValue({ kind: 'fresh', status: { ...base, textKey: 'reader' } })
    management.status.value = live
    const tab = useStoryGuideTabStatus(() => 1)
    await flushPromises()
    expect(tab.mayBuild.value).toBe(false)
    expect(tab.status.value).toMatchObject({ textKey: 'live' })
    management.status.value = null
    expect(tab.status.value).toMatchObject({ textKey: 'reader' })
  })
})
