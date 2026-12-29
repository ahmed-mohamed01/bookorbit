import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ admin: true }))

vi.mock('@/features/absorb-settings-sync/api/absorb-settings-sync', () => ({
  fetchAbsorbSettingsSync: vi.fn<() => Promise<unknown>>().mockResolvedValue({ enabled: false, users: [] }),
  updateAbsorbSettingsSync: vi.fn<() => Promise<unknown>>(),
  purgeAbsorbSettingsUser: vi.fn<() => Promise<unknown>>(),
  purgeAbsorbSettingsAll: vi.fn<() => Promise<unknown>>(),
}))
vi.mock('@/features/absorb-settings-sync/api/my-copies', () => ({
  fetchMyCopies: vi.fn<() => Promise<unknown>>().mockResolvedValue([]),
  exportMyCopy: vi.fn<() => Promise<void>>(),
  deleteMyCopy: vi.fn<() => Promise<void>>(),
  SettingsSyncDisabledError: class extends Error {},
}))
vi.mock('@/features/recommendations/components/DiscoverTasteRankingSettings.vue', () => ({
  default: { template: '<div data-testid="discovery-settings" />' },
}))
vi.mock('@/features/recommendations/components/DiscoverAiSettings.vue', () => ({
  default: { emits: ['saved'], template: '<button data-testid="discover-ai-settings" @click="$emit(\'saved\')" />' },
}))
const critics = vi.hoisted(() => ({ mounted: vi.fn<() => void>(), load: vi.fn<() => Promise<void>>() }))
vi.mock('@/features/recommendations/components/DiscoverCriticSettings.vue', () => ({
  default: { mounted: critics.mounted, methods: { load: critics.load }, template: '<div data-testid="discover-critic-settings" />' },
}))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => auth.admin }) }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }))

import ForkAdminSettings from '../ForkAdminSettings.vue'

describe('ForkAdminSettings', () => {
  it.each([
    { admin: true, shown: 'absorb-settings-sync', hidden: 'my-stored-copies' },
    { admin: false, shown: 'my-stored-copies', hidden: 'absorb-settings-sync' },
  ])('shows $shown when admin is $admin', async ({ admin, shown, hidden }) => {
    auth.admin = admin
    const wrapper = mount(ForkAdminSettings)
    await flushPromises()

    expect(wrapper.find(`[data-testid="${shown}"]`).exists()).toBe(true)
    expect(wrapper.find(`[data-testid="${hidden}"]`).exists()).toBe(false)
    expect(wrapper.find('[data-testid="discover-ai-settings"]').exists()).toBe(admin)
    expect(wrapper.find('[data-testid="discovery-settings"]').exists()).toBe(admin)
    expect(wrapper.find('[data-testid="discover-critic-settings"]').exists()).toBe(admin)
  })

  it('puts Discovery first among the Discover settings', async () => {
    auth.admin = true
    const wrapper = mount(ForkAdminSettings)
    await flushPromises()
    const shown = wrapper.findAll('[data-testid^="discover"]').map((part) => part.attributes('data-testid'))
    expect(shown).toEqual(['discovery-settings', 'discover-ai-settings', 'discover-critic-settings'])
  })

  it('reads the critic settings again after the search server is saved', async () => {
    auth.admin = true
    const wrapper = mount(ForkAdminSettings)
    critics.mounted.mockClear()
    await wrapper.get('[data-testid="discover-ai-settings"]').trigger('click')
    expect(critics.load).toHaveBeenCalledOnce()
    expect(critics.mounted).not.toHaveBeenCalled()
  })
})
