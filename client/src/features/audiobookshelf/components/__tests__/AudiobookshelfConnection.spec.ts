import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import type { AudiobookshelfSettings } from '@bookorbit/types'
import type { AudiobookshelfDraft } from '../../composables/useAudiobookshelfDraft'
import AudiobookshelfConnection from '../AudiobookshelfConnection.vue'

type TestResult = { success: boolean; username?: string; error?: string }

const settings = ref<Partial<AudiobookshelfSettings> | null>(null)
const saving = ref(false)
const testing = ref(false)
const syncing = ref(false)
const mocks = vi.hoisted(() => ({
  testConnection: vi.fn<(payload: { serverUrl: string; apiToken?: string }) => Promise<TestResult>>(),
  disconnect: vi.fn<() => Promise<boolean>>(),
  fetchSettings: vi.fn<(options?: { force?: boolean }) => Promise<void>>(),
  syncNow: vi.fn<() => Promise<boolean>>(),
  syncAll: vi.fn<() => Promise<boolean>>(),
  fullResync: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('../../composables/useAudiobookshelfSettings', () => ({
  useAudiobookshelfSettings: () => ({ settings, saving, testing, error: ref(null), ...mocks }),
}))
vi.mock('../../composables/useAudiobookshelfSync', () => ({
  useAudiobookshelfSync: () => ({ syncing, syncMode: ref(null), error: ref(null), ...mocks }),
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }))

const saved: Partial<AudiobookshelfSettings> = {
  serverUrl: 'https://abs.example.com',
  tokenConfigured: true,
  enabled: true,
  tokenRejected: false,
  selectedBookCount: 0,
  lastSyncedAt: null,
  lastSyncError: null,
}

const ConfirmDialog = {
  name: 'ConfirmDialog',
  props: ['open', 'description'],
  emits: ['confirm', 'cancel'],
  template: '<div v-if="open" data-testid="confirm">{{ description }}<button @click="$emit(\'confirm\')">yes</button></div>',
}

function mountConnection(draft: Partial<AudiobookshelfDraft> = {}) {
  const model = reactive({ serverUrl: settings.value?.serverUrl ?? '', apiToken: '', ...draft }) as AudiobookshelfDraft
  const wrapper = mount(AudiobookshelfConnection, {
    props: { modelValue: model },
    global: { stubs: { AudiobookshelfSyncProgress: true, ConfirmDialog } },
  })
  return { wrapper, button: (label: string) => wrapper.findAll('button').find((button) => button.text().includes(label)) }
}

describe('AudiobookshelfConnection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    settings.value = { ...saved }
    saving.value = false
    testing.value = false
    syncing.value = false
    mocks.testConnection.mockResolvedValue({ success: true, username: 'ada' })
    mocks.disconnect.mockResolvedValue(true)
    mocks.syncNow.mockResolvedValue(true)
    mocks.syncAll.mockResolvedValue(true)
  })

  it('never shows the saved token, only that one is kept', () => {
    const input = mountConnection().wrapper.get('#audiobookshelf-token').element as HTMLInputElement
    expect(input.value).toBe('')
    expect(input.placeholder).toContain('Leave blank to keep it')
  })

  it('has nothing to sync or test before a server is given', () => {
    settings.value = { ...saved, serverUrl: null, tokenConfigured: false }
    const { wrapper, button } = mountConnection()
    expect(wrapper.get('[data-testid="connection-status"]').text()).toBe('Not connected')
    expect(button('Test connection')!.attributes('disabled')).toBeDefined()
    expect(button('Sync now')).toBeUndefined()
    expect(button('Disconnect')).toBeUndefined()
  })

  it('tests what is typed, trimmed, and names the account', async () => {
    const { wrapper, button } = mountConnection({ serverUrl: ' https://abs.example.com ', apiToken: ' test-token ' })
    await button('Test connection')!.trigger('click')
    await flushPromises()
    expect(mocks.testConnection).toHaveBeenCalledWith({ serverUrl: 'https://abs.example.com', apiToken: 'test-token' })
    expect(wrapper.text()).toContain('Connected as ada')
    expect(mocks.fetchSettings).not.toHaveBeenCalled()
  })

  it('says a refused token keeps the setup, and reads the settings again once it works', async () => {
    settings.value = { ...saved, tokenRejected: true, lastSyncError: 'Invalid token' }
    const { wrapper, button } = mountConnection()
    expect(wrapper.get('[data-testid="token-refused"]').text()).toContain('Your setup is kept')
    expect(wrapper.find('[data-testid="last-sync-error"]').exists()).toBe(false)
    await button('Test connection')!.trigger('click')
    await flushPromises()
    expect(mocks.fetchSettings).toHaveBeenCalledWith({ force: true })
  })

  it('offers every book once when only chosen books sync, and says why Sync now waits', async () => {
    settings.value = { ...saved, enabled: false }
    const { wrapper, button } = mountConnection()
    expect(wrapper.get('[data-testid="sync-coverage"]').text()).toBe('No books turned on yet')
    expect(button('Sync now')!.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Turn on a book in the list below first')
    await button('Sync all books once')!.trigger('click')
    expect(mocks.syncAll).toHaveBeenCalledTimes(1)
  })

  it('syncs the chosen books by hand', async () => {
    settings.value = { ...saved, enabled: false, selectedBookCount: 3 }
    const { wrapper, button } = mountConnection()
    expect(wrapper.get('[data-testid="sync-coverage"]').text()).toBe('3 books turned on')
    await button('Sync now')!.trigger('click')
    expect(mocks.syncNow).toHaveBeenCalledTimes(1)
  })

  it('disconnects only after saying what goes', async () => {
    const { wrapper, button } = mountConnection()
    await button('Disconnect')!.trigger('click')
    expect(mocks.disconnect).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="confirm"]').text()).toContain('deletes the server address, the token and every setting')
    await wrapper.get('[data-testid="confirm"] button').trigger('click')
    await flushPromises()
    expect(mocks.disconnect).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSettings).toHaveBeenCalledExactlyOnceWith({ force: true })
  })
})
