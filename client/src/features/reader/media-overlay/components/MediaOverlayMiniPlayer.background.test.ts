import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import MediaOverlayMiniPlayer from './MediaOverlayMiniPlayer.vue'
import { useMediaOverlay } from '../composables/useMediaOverlay'
import type { FoliateMediaOverlay } from '@/features/reader/epub/composables/useFoliate'

const openHeadlessNarration = vi.hoisted(() => vi.fn<() => Promise<unknown>>())
vi.mock('../lib/headless-narration', () => ({ openHeadlessNarration }))

const book = { bookId: 1, bookFileId: 2, title: 'Mistborn', author: 'Brandon Sanderson', coverUrl: null, totalChapters: 5 }

function makeEngine() {
  return Object.assign(new EventTarget(), {
    start: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    pause: vi.fn<() => void>(),
    resume: vi.fn<() => void>(),
    stop: vi.fn<() => void>(),
    next: vi.fn<() => void>(),
    prev: vi.fn<() => void>(),
    setRate: vi.fn<(rate: number) => void>(),
    setVolume: vi.fn<(volume: number) => void>(),
  })
}

enableAutoUnmount(afterEach)

// Upstream's bar on the fork's narration state, with no reader open: the session a reload brings back.
describe('MediaOverlayMiniPlayer with background narration', () => {
  let engine: ReturnType<typeof makeEngine>

  beforeEach(() => {
    engine = makeEngine()
    const sink = { saveProgress: vi.fn<() => void>(), flush: vi.fn<() => void>(), release: vi.fn<() => void>() }
    openHeadlessNarration.mockReset().mockResolvedValue({ mediaOverlay: engine, sink })

    const narration = useMediaOverlay()
    narration.stop()
    narration.restoreBackground(7)
    narration.start(makeEngine() as unknown as FoliateMediaOverlay, () => undefined, book)
    narration.currentFragment.value = 'c2.xhtml#s9'
    narration.currentSectionIndex.value = 2
    narration.pause()
    const snapshot = { ...sessionStorage }
    narration.stop()
    for (const [key, value] of Object.entries(snapshot)) sessionStorage.setItem(key, value as string)
    narration.restoreBackground(7)
  })

  afterEach(() => {
    vi.useRealTimers()
    useMediaOverlay().stop()
  })

  function mountBar() {
    const wrapper = mount(MediaOverlayMiniPlayer, { props: { docked: true } })
    const press = async (label: string) => {
      await wrapper.get(`[aria-label="${label}"]`).trigger('click')
      await vi.dynamicImportSettled()
      await flushPromises()
    }
    return { wrapper, press }
  }

  it('shows the restored session paused, plays it, pauses it and steps through it', async () => {
    const { wrapper, press } = mountBar()
    expect(wrapper.text()).toContain('Mistborn')

    await press('Play narration')
    expect(engine.start).toHaveBeenCalledWith(2, expect.any(Function))
    await press('Next sentence')
    await press('Previous sentence')
    expect(engine.next).toHaveBeenCalledOnce()
    expect(engine.prev).toHaveBeenCalledOnce()

    await press('Pause narration')
    expect(engine.pause).toHaveBeenCalledOnce()
    await press('Play narration')
    expect(engine.resume).toHaveBeenCalledOnce()
  })

  it('keeps a speed chosen before the engine exists', async () => {
    const { wrapper, press } = mountBar()
    await press('Show controls')
    await wrapper.get('input[type="range"]').setValue('1.5')
    await press('Play narration')

    expect(engine.setRate).toHaveBeenCalledWith(1.5)
  })

  it('stops playback when its sleep timer runs out', async () => {
    const { wrapper, press } = mountBar()
    await press('Play narration')
    await press('Show controls')
    vi.useFakeTimers()
    const preset = wrapper.find('[aria-pressed][aria-label]')
    await preset.trigger('click')
    const minutes = useMediaOverlay().sleepTimer.activeMinutes.value ?? 0
    expect(minutes).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(minutes * 60_000 + 1000)

    expect(engine.pause).toHaveBeenCalledOnce()
    expect(useMediaOverlay().isPlaying.value).toBe(false)
  })

  it('shows why playback failed and disappears on stop', async () => {
    openHeadlessNarration.mockRejectedValue(new Error('offline'))
    const { wrapper, press } = mountBar()
    await press('Play narration')
    expect(wrapper.get('[role="alert"]').text()).toBe('offline')

    await press('Stop narration')
    expect(wrapper.find('button').exists()).toBe(false)
    expect(useMediaOverlay().isActive.value).toBe(false)
  })
})
