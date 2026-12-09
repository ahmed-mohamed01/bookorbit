import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/features/absorb-settings-sync/api/absorb-settings-sync', () => ({
  fetchAbsorbSettingsSync: vi.fn<() => Promise<unknown>>().mockResolvedValue({ enabled: false, users: [] }),
  updateAbsorbSettingsSync: vi.fn<() => Promise<unknown>>(),
  purgeAbsorbSettingsUser: vi.fn<() => Promise<unknown>>(),
  purgeAbsorbSettingsAll: vi.fn<() => Promise<unknown>>(),
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }))

import ForkAdminSettings from '../ForkAdminSettings.vue'

describe('ForkAdminSettings', () => {
  it('shows the Absorb settings sync section', async () => {
    const wrapper = mount(ForkAdminSettings)
    await flushPromises()

    expect(wrapper.find('[data-testid="absorb-settings-sync"]').exists()).toBe(true)
  })
})
