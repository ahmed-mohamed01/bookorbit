import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AbsorbSettingsSyncAdminState, AbsorbSettingsSyncPurgeResult, UpdateAbsorbSettingsSyncPayload } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  fetchState: vi.fn<() => Promise<AbsorbSettingsSyncAdminState>>(),
  update: vi.fn<(payload: UpdateAbsorbSettingsSyncPayload) => Promise<AbsorbSettingsSyncAdminState>>(),
  purgeUser: vi.fn<(userId: number) => Promise<void>>(),
  purgeAll: vi.fn<() => Promise<AbsorbSettingsSyncPurgeResult>>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('../../api/absorb-settings-sync', () => ({
  fetchAbsorbSettingsSync: mocks.fetchState,
  updateAbsorbSettingsSync: mocks.update,
  purgeAbsorbSettingsUser: mocks.purgeUser,
  purgeAbsorbSettingsAll: mocks.purgeAll,
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>(), error: mocks.toastError } }))

import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatBytes } from '@/lib/formatting'
import AbsorbSettingsSyncSettings from '../AbsorbSettingsSyncSettings.vue'

const WITH_USERS: AbsorbSettingsSyncAdminState = {
  enabled: true,
  users: [
    {
      userId: 2,
      username: 'sam',
      name: 'Sam Reader',
      updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
      bytes: 2048,
      versions: 2,
      totalBytes: 4096,
      lastDevice: 'Sam’s iPad',
    },
    {
      userId: 3,
      username: 'kim',
      name: null,
      updatedAt: new Date(Date.now() - 7_200_000).toISOString(),
      bytes: 300,
      versions: 1,
      totalBytes: 300,
      lastDevice: null,
    },
  ],
}

async function mountSection() {
  const wrapper = mount(AbsorbSettingsSyncSettings)
  await flushPromises()
  return wrapper
}

function dialogs(wrapper: Awaited<ReturnType<typeof mountSection>>) {
  return wrapper.findAllComponents(ConfirmDialog)
}

describe('AbsorbSettingsSyncSettings', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset())
    mocks.fetchState.mockResolvedValue(WITH_USERS)
  })

  it('shows the switch, latest copy size, and backup history for each user', async () => {
    const wrapper = await mountSection()

    expect(wrapper.get('[data-testid="absorb-settings-sync-toggle"]').attributes('aria-checked')).toBe('true')
    const rows = wrapper.findAll('[data-testid="absorb-settings-sync-user"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('Sam Reader')
    expect(rows[0]!.text()).toContain('2 kB')
    expect(rows[0]!.text()).toContain('2 copies · 4 kB · last from Sam’s iPad')
    expect(rows[1]!.text()).toContain('kim')
    expect(rows[1]!.text()).toContain(`1 copy · ${formatBytes(300)} · last from unknown device`)
  })

  it('says when no one has stored settings', async () => {
    mocks.fetchState.mockResolvedValue({ enabled: false, users: [] })
    const wrapper = await mountSection()

    expect(wrapper.get('[data-testid="absorb-settings-sync-empty"]').text()).toBe('No one has stored settings yet.')
    expect(wrapper.find('[data-testid="absorb-settings-sync-purge-all"]').exists()).toBe(false)
  })

  it('saves the switch as soon as it is flipped', async () => {
    mocks.update.mockResolvedValue({ ...WITH_USERS, enabled: false })
    const wrapper = await mountSection()

    await wrapper.get('[data-testid="absorb-settings-sync-toggle"]').trigger('click')
    await flushPromises()

    expect(mocks.update).toHaveBeenCalledWith({ enabled: false })
    expect(wrapper.get('[data-testid="absorb-settings-sync-toggle"]').attributes('aria-checked')).toBe('false')
  })

  it('asks before purging one user and purges only after confirming', async () => {
    mocks.purgeUser.mockResolvedValue()
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="absorb-settings-sync-purge-user"]')[0]!.trigger('click')
    expect(dialogs(wrapper)[0]!.props('open')).toBe(true)
    expect(mocks.purgeUser).not.toHaveBeenCalled()

    mocks.fetchState.mockResolvedValue({ enabled: true, users: [WITH_USERS.users[1]!] })
    dialogs(wrapper)[0]!.vm.$emit('confirm')
    await flushPromises()

    expect(mocks.purgeUser).toHaveBeenCalledWith(2)
    expect(wrapper.findAll('[data-testid="absorb-settings-sync-user"]')).toHaveLength(1)
    expect(dialogs(wrapper)[0]!.props('open')).toBe(false)
  })

  it('does not purge when the confirmation is cancelled', async () => {
    const wrapper = await mountSection()

    await wrapper.get('[data-testid="absorb-settings-sync-purge-all"]').trigger('click')
    expect(dialogs(wrapper)[1]!.props('open')).toBe(true)
    dialogs(wrapper)[1]!.vm.$emit('cancel')
    await flushPromises()

    expect(mocks.purgeAll).not.toHaveBeenCalled()
    expect(dialogs(wrapper)[1]!.props('open')).toBe(false)
  })

  it('purges everyone after confirming', async () => {
    mocks.purgeAll.mockResolvedValue({ deleted: 2 })
    const wrapper = await mountSection()

    await wrapper.get('[data-testid="absorb-settings-sync-purge-all"]').trigger('click')
    mocks.fetchState.mockResolvedValue({ enabled: true, users: [] })
    dialogs(wrapper)[1]!.vm.$emit('confirm')
    await flushPromises()

    expect(mocks.purgeAll).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="absorb-settings-sync-empty"]').exists()).toBe(true)
  })

  it('tells the admin when a purge fails', async () => {
    mocks.purgeAll.mockRejectedValue(new Error('offline'))
    const wrapper = await mountSection()

    await wrapper.get('[data-testid="absorb-settings-sync-purge-all"]').trigger('click')
    dialogs(wrapper)[1]!.vm.$emit('confirm')
    await flushPromises()

    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't purge the stored settings.")
  })

  it('keeps the list and says so when a refresh fails', async () => {
    const wrapper = await mountSection()
    mocks.purgeUser.mockResolvedValue()
    mocks.fetchState.mockRejectedValue(new Error('offline'))

    await wrapper.findAll('[data-testid="absorb-settings-sync-purge-user"]')[0]!.trigger('click')
    dialogs(wrapper)[0]!.vm.$emit('confirm')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="absorb-settings-sync-user"]')).toHaveLength(2)
    expect(wrapper.get('[data-testid="absorb-settings-sync-stale"]').text()).toContain('out of date')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('shows the load failure when nothing was ever loaded', async () => {
    mocks.fetchState.mockRejectedValue(new Error('offline'))
    const wrapper = await mountSection()

    expect(wrapper.text()).toContain("Couldn't load the Absorb settings sync status.")
  })
})
