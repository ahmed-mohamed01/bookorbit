import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AudioConvertSettings, UpdateAudioConvertSettingsPayload } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<() => Promise<AudioConvertSettings>>(),
  update: vi.fn<(payload: UpdateAudioConvertSettingsPayload) => Promise<AudioConvertSettings>>(),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }))
vi.mock('../../api/audio-convert', async (original) => ({
  ...(await original<typeof import('../../api/audio-convert')>()),
  fetchAudioConvertSettings: mocks.fetch,
  updateAudioConvertSettings: mocks.update,
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }))

import AudioConvertSettingsSection from '../AudioConvertSettingsSection.vue'

const STORED: AudioConvertSettings = {
  enabled: true,
  autoConvert: false,
  codec: 'auto',
  bitrate: '128k',
  channels: 2,
  embedChapters: true,
  embedMetadata: true,
  backupDays: 14,
  updatedAt: null,
}

enableAutoUnmount(afterEach)

describe('AudioConvertSettingsSection', () => {
  beforeEach(() => {
    mocks.fetch.mockReset().mockResolvedValue(STORED)
    mocks.update.mockReset().mockImplementation(async (payload) => ({ ...STORED, ...payload }))
  })

  async function open() {
    const wrapper = mount(AudioConvertSettingsSection)
    await flushPromises()
    return {
      wrapper,
      save: async () => {
        await wrapper.get('form').trigger('submit')
        await flushPromises()
      },
    }
  }

  it('saves only what changed', async () => {
    const { wrapper, save } = await open()
    await wrapper.get('#audio-convert-backup-days').setValue('7')
    await save()
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ backupDays: 7 })
  })

  it('sends "as in the original" as no channel count', async () => {
    const { wrapper, save } = await open()
    const keep = wrapper.findAll('[role="radio"]').find((radio) => radio.text() === 'Keep')!
    await keep.trigger('click')
    await save()
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ channels: null })
  })
})
