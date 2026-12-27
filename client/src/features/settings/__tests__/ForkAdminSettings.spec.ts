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
vi.mock('@/features/recommendations/components/DiscoverAiSettings.vue', () => ({
  default: { template: '<div data-testid="discover-ai-settings" />' },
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
  })
})
