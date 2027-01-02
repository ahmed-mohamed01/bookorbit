import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { BookDetail, EditionSyncBookState, ReadAloudProgressSync } from '@bookorbit/types'
import { editionSyncState, readAloudSync } from '@/features/book/lib/__tests__/sync-fixtures'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  toastError: vi.fn<(message: string) => void>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

import { TIMINGS_POLL_MS, useEditionSyncToggle } from '../useEditionSyncToggle'

const EPUB = { id: 1, format: 'epub', role: 'primary', sizeBytes: 1, mediaOverlay: null }
const AUDIO = { id: 2, format: 'm4b', role: 'content', sizeBytes: 1, mediaOverlay: null }
const READ_ALONG = { id: 3, format: 'epub', role: 'content', sizeBytes: 1, mediaOverlay: { available: true } }

function filesFor(editionCount: number) {
  return editionCount >= 3 ? [EPUB, AUDIO, READ_ALONG] : [EPUB, AUDIO]
}

const UNLINKED = readAloudSync({ state: 'unavailable', unavailableReason: 'no_media_overlay_epub', source: null })
const ALIGNED = readAloudSync({ source: 'alignment', overlayFileId: null })
const OFF = readAloudSync({ source: 'alignment', state: 'disabled', mode: 'disabled' })

interface SetupOptions {
  editionCount?: number
  eligible?: boolean
  syncEnabled?: boolean
  sync?: ReadAloudProgressSync
  saves?: boolean
  visible?: boolean
  busy?: boolean
  files?: unknown[]
}

function setup(options: SetupOptions = {}) {
  const { editionCount = 2, eligible = true, syncEnabled = false, saves = true } = options
  const state = ref<EditionSyncBookState | null>(editionSyncState({}, { editionCount, eligible, syncEnabled }))
  const sync = ref(options.sync ?? UNLINKED)
  const setSyncEnabled = vi.fn<(enabled: boolean) => Promise<boolean>>(async (enabled) => {
    if (saves) state.value = { ...state.value!, syncEnabled: enabled }
    return saves
  })
  const onSaved = vi.fn<(book: BookDetail) => void>((book) => {
    if (book.readAloudSync) sync.value = book.readAloudSync
  })
  const refresh = vi.fn<() => Promise<void>>(() => Promise.resolve())
  const scope = effectScope()
  const toggle = scope.run(() =>
    useEditionSyncToggle({
      book: () =>
        ({ id: 7, readAloudSync: sync.value, files: options.files ?? filesFor(editionCount), formatPriority: null }) as unknown as BookDetail,
      editionSync: {
        visible: ref(options.visible ?? true),
        state,
        editionCount: computed(() => state.value?.editionCount ?? 2),
        busy: ref(options.busy ?? false),
        setSyncEnabled,
        refresh,
      } as never,
      status: { sync: computed(() => sync.value), loadState: ref(null) },
      onSaved,
    }),
  )!
  return { toggle, state, sync, setSyncEnabled, onSaved, refresh, scope }
}

function answer(body: unknown, ok = true) {
  mocks.api.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 500 })))
}

const READ_ALOUD_URL = '/api/v1/books/7/read-aloud-sync'
const modeCall = (mode: string) => [READ_ALOUD_URL, expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ mode }) })] as const

describe('useEditionSyncToggle', () => {
  beforeEach(() => {
    mocks.api.mockReset()
    mocks.toastError.mockReset()
    answer({ id: 7 })
  })

  it('read-along: header counts editions and writes the read-aloud mode only', async () => {
    const { toggle, setSyncEnabled, onSaved } = setup({ editionCount: 3, eligible: false, sync: readAloudSync() })
    expect(toggle.count.value).toBe(3)
    expect(toggle.checked.value).toBe(true)
    await toggle.toggle(false)
    expect(setSyncEnabled).not.toHaveBeenCalled()
    expect(mocks.api).toHaveBeenCalledWith(...modeCall('disabled'))
    expect(onSaved).toHaveBeenCalled()
  })

  it('index book: one edition sync call switches sync off, and the book takes the new answer', async () => {
    const { toggle, setSyncEnabled, sync } = setup({ syncEnabled: true, sync: ALIGNED })
    answer(OFF)
    await toggle.toggle(false)
    expect(setSyncEnabled).toHaveBeenCalledWith(false)
    expect(mocks.api.mock.calls).toEqual([[READ_ALOUD_URL]])
    expect(sync.value).toEqual(OFF)
    expect(toggle.checked.value).toBe(false)
  })

  it('index book: turning on also shows a book whose read-aloud mode was off', async () => {
    const { toggle, setSyncEnabled } = setup({ sync: OFF })
    expect(toggle.checked.value).toBe(false)
    answer(ALIGNED)
    await toggle.toggle(true)
    expect(setSyncEnabled).toHaveBeenCalledWith(true)
    expect(toggle.checked.value).toBe(true)
  })

  it('index book: reads as on while saved timings sync it, even when edition sync left it out', () => {
    expect(setup({ syncEnabled: false, sync: ALIGNED }).toggle.checked.value).toBe(true)
  })

  it('index book: holds the new value while it saves, and locks', async () => {
    const { toggle } = setup({ syncEnabled: true, sync: ALIGNED })
    answer(OFF)
    const saving = toggle.toggle(false)
    expect(toggle.checked.value).toBe(false)
    expect(toggle.disabled.value).toBe(true)
    await saving
    expect(toggle.disabled.value).toBe(false)
  })

  it('index book: a failed save changes nothing', async () => {
    const { toggle, onSaved } = setup({ syncEnabled: true, sync: ALIGNED, saves: false })
    await toggle.toggle(false)
    expect(mocks.api).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(toggle.checked.value).toBe(true)
  })

  it('index book: leaves the answer to the page when it cannot be read after saving', async () => {
    const { toggle, onSaved } = setup({ sync: OFF })
    answer({}, false)
    await toggle.toggle(true)
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ readAloudSyncDeferred: true, readAloudSync: expect.objectContaining({ mode: 'auto', state: 'unavailable' }) }),
    )
    expect(toggle.checked.value).toBe(true)
  })

  it('index book: asks again when its index finishes or its timings are still missing', async () => {
    const { toggle, state, sync } = setup({ syncEnabled: true })
    state.value = editionSyncState({ status: 'running' })
    await flushPromises()
    answer(ALIGNED)
    state.value = editionSyncState({ status: 'ready' })
    await flushPromises()
    expect(sync.value).toEqual(ALIGNED)
    expect(toggle.kind.value).toBe('index')

    mocks.api.mockClear()
    state.value = editionSyncState({ status: 'ready' })
    await nextTick()
    expect(mocks.api).not.toHaveBeenCalled()
  })

  describe('while the timings of a finished index are still to be saved', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())
    const ready = (alignment?: 'pending' | 'saved' | 'failed') => editionSyncState({ status: 'ready', alignment })

    it('asks again at an interval, and stops once the book syncs', async () => {
      const { state, sync, refresh, toggle } = setup({ syncEnabled: true })
      state.value = ready('pending')
      answer(UNLINKED)
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS)
      expect(refresh).toHaveBeenCalledOnce()

      answer(ALIGNED)
      refresh.mockImplementation(async () => void (state.value = ready('saved')))
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS)
      expect(sync.value).toEqual(ALIGNED)
      expect(toggle.checked.value).toBe(true)
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS * 3)
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    it.each(['failed', undefined] as const)('does not ask when the answer is %s', async (alignment) => {
      const { state, refresh } = setup({ syncEnabled: true })
      state.value = ready(alignment)
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS * 2)
      expect(refresh).not.toHaveBeenCalled()
    })

    it('goes on asking when the saved timings are missing, as the server saves them again', async () => {
      const { state, refresh } = setup({ syncEnabled: true })
      state.value = ready('saved')
      answer(UNLINKED)
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS)
      expect(refresh).toHaveBeenCalledOnce()
    })

    it('stops when the page is left, and does not ask for a book that is off or already syncs', async () => {
      const left = setup({ syncEnabled: true })
      left.state.value = ready('pending')
      await nextTick()
      left.scope.stop()
      const off = setup()
      off.state.value = { ...ready('pending'), syncEnabled: false }
      const synced = setup({ syncEnabled: true, sync: ALIGNED })
      synced.state.value = ready('pending')
      await vi.advanceTimersByTimeAsync(TIMINGS_POLL_MS * 2)
      for (const { refresh } of [left, off, synced]) expect(refresh).not.toHaveBeenCalled()
    })
  })

  it('any other book has no header toggle', () => {
    expect(setup({ eligible: false }).toggle.count.value).toBeNull()
  })

  it('saved timings keep a switch without edition sync, and it writes the read-aloud mode', async () => {
    const { toggle, setSyncEnabled } = setup({ visible: false, busy: true, sync: ALIGNED })
    expect(toggle.kind.value).toBe('alignment')
    expect(toggle.count.value).toBe(2)
    expect(toggle.checked.value).toBe(true)
    await toggle.toggle(false)
    expect(setSyncEnabled).not.toHaveBeenCalled()
    expect(mocks.api).toHaveBeenCalledWith(...modeCall('disabled'))
    expect(setup({ visible: false, sync: OFF }).toggle.kind.value).toBe('alignment')
  })

  it('says so when the read-aloud mode cannot be saved', async () => {
    const { toggle } = setup({ visible: false, sync: ALIGNED })
    answer({}, false)
    await toggle.toggle(false)
    expect(mocks.toastError).toHaveBeenCalledWith('book.detail.details.readAloudSync.saveFailed')
    expect(toggle.checked.value).toBe(true)
  })

  it('read-along: stays when edition sync is hidden, without the permission or with the user setting off', async () => {
    const { toggle, setSyncEnabled } = setup({ editionCount: 3, eligible: false, visible: false, busy: true, sync: readAloudSync() })
    expect(toggle.kind.value).toBe('readAlong')
    expect(toggle.count.value).toBe(3)
    expect(toggle.disabled.value).toBe(false)
    await toggle.toggle(false)
    expect(setSyncEnabled).not.toHaveBeenCalled()
    expect(mocks.api).toHaveBeenCalledWith(...modeCall('disabled'))
  })

  it('read-along: an ebook beside the read-along without audio still counts as a pair', () => {
    const { toggle } = setup({ visible: false, files: [EPUB, READ_ALONG] })
    expect(toggle.kind.value).toBe('readAlong')
    expect(toggle.count.value).toBe(2)
  })

  it('read-along alone has nothing to sync', () => {
    const { toggle } = setup({ visible: false, files: [READ_ALONG] })
    expect(toggle.kind.value).toBe('none')
    expect(toggle.count.value).toBeNull()
  })

  it('index book: hidden while edition sync is not visible and nothing links it', () => {
    const { toggle } = setup({ visible: false, syncEnabled: true })
    expect(toggle.kind.value).toBe('none')
    expect(toggle.count.value).toBeNull()
  })
})
