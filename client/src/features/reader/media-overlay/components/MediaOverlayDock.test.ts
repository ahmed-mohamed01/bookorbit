import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope, type Ref } from 'vue'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import MediaOverlayDock from './MediaOverlayDock.vue'
import MediaOverlayStartButton from './MediaOverlayStartButton.vue'
import { useMediaOverlay } from '../composables/useMediaOverlay'
import { registerNarrationReader, registerNarrationReaderLayer } from '../composables/useNarrationReaderLayer'
import { useAudiobookPlayer } from '@/features/audio-player/composables/useAudiobookPlayer'
import { registerFullPlayer, registerNowPlayingSlot } from '@/features/audio-player/composables/useNowPlayingSlot'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'

vi.mock('../composables/useMediaOverlay', async () => {
  const { ref } = await import('vue')
  const state = {
    isActive: ref(false),
    isPlaying: ref(false),
    isWaitingForAudio: ref(false),
    isDetached: ref(false),
    isBackground: ref(false),
    isAwaitingPlay: ref(false),
    error: ref<string | null>(null),
    currentFragment: ref<string | null>(null),
    currentBook: ref<{ title: string; author: string; coverUrl: string | null } | null>(null),
    currentSectionIndex: ref<number | null>(null),
    toggle: vi.fn<() => void>(),
    pause: vi.fn<() => void>(),
    narrateFromHere: vi.fn<() => void>(),
    returnToNarration: vi.fn<() => void>(),
    sleepTimer: {
      activeMinutes: ref<number | null>(null),
      remainingSeconds: ref<number | null>(null),
      startTimer: vi.fn<(minutes: number) => void>(),
      cancelTimer: vi.fn<() => void>(),
    },
  }
  return { useMediaOverlay: () => state }
})

vi.mock('@/features/audio-player/composables/useAudiobookPlayer', async () => {
  const { ref } = await import('vue')
  const player = { session: ref<object | null>(null), status: ref('idle'), isPlaying: ref(false) }
  return { useAudiobookPlayer: () => player }
})

// The real flag is a read-only computed; the mock is a ref the tests drive.
const audiobook = () => useAudiobookPlayer() as unknown as { session: Ref<object | null>; status: Ref<string>; isPlaying: Ref<boolean> }
const waitingForAudio = (state: ReturnType<typeof useMediaOverlay>) => state.isWaitingForAudio as Ref<boolean>

function mountDock({ teleport = false } = {}) {
  return mount(MediaOverlayDock, {
    attachTo: document.body,
    global: {
      stubs: {
        transition: false,
        teleport: !teleport,
        MediaOverlayFullPlayer: {
          emits: ['minimise'],
          template: '<div data-test="full-player"><button data-test="inside" /><button data-narration-minimise @click="$emit(\'minimise\')" /></div>',
        },
      },
    },
  })
}

enableAutoUnmount(afterEach)

describe('MediaOverlayDock', () => {
  let reader: EffectScope
  let unregisterLayer: () => void

  beforeEach(async () => {
    const state = useMediaOverlay()
    state.isActive.value = false
    state.isPlaying.value = true
    waitingForAudio(state).value = false
    state.isDetached.value = false
    state.isBackground.value = false
    state.isAwaitingPlay.value = false
    state.error.value = null
    vi.mocked(state.toggle).mockClear()
    vi.mocked(state.pause)
      .mockReset()
      .mockImplementation(() => {
        state.isPlaying.value = false
      })
    useTtsMiniPlayerUi().setReaderFooterVisible(true)
    audiobook().session.value = null
    audiobook().status.value = 'idle'
    audiobook().isPlaying.value = false
    reader = effectScope()
    reader.run(registerNarrationReader)
    unregisterLayer = registerNarrationReaderLayer(document.createElement('div'))
  })

  afterEach(() => {
    reader.stop()
    unregisterLayer()
  })

  async function startNarration() {
    const wrapper = mountDock()
    useMediaOverlay().isActive.value = true
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('puts the pill and the player in the frame of the ebook reader', async () => {
    unregisterLayer()
    const frame = mount(MediaOverlayStartButton, { attachTo: document.body, props: { visible: false } })
    const wrapper = mountDock({ teleport: true })
    useMediaOverlay().isActive.value = true
    await wrapper.vm.$nextTick()

    const pill = frame.get('[data-dock="pill"]')
    expect(pill.classes()).toEqual(expect.arrayContaining(['absolute', 'left-1/2', '-translate-x-1/2']))

    await new DOMWrapper(pill.element).get('[aria-label="Open narration controls"]').trigger('click')
    expect(frame.element.querySelector('[data-dock="full"]')).toBeTruthy()
  })

  it('stays on the page in a reader that has no frame for it', async () => {
    unregisterLayer()
    const wrapper = await startNarration()
    useTtsMiniPlayerUi().setReaderFooterVisible(false)
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-dock="pill"]').classes()).toContain('fixed')
  })

  it('is hidden in the app shell, which has its own bar, and between pages', async () => {
    const wrapper = await startNarration()
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)

    const slot = mount({ setup: registerNowPlayingSlot, template: '<div />' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)

    slot.unmount()
    reader.stop()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)
  })

  it('gives way to an audiobook that played last and comes back, collapsed, when narration plays', async () => {
    const wrapper = await startNarration()
    const state = useMediaOverlay()
    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    expect(wrapper.find('[data-dock="full"]').exists()).toBe(true)

    state.isPlaying.value = false
    audiobook().session.value = {}
    audiobook().status.value = 'ready'
    audiobook().isPlaying.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)

    audiobook().isPlaying.value = false
    state.isPlaying.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)
  })

  it('fades out when narration stops, but leaves at once for another player', async () => {
    const finished = new Promise<void>(() => undefined)
    const animate = vi.fn<() => { finished: Promise<void> }>(() => ({ finished }))
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    try {
      const wrapper = await startNarration()
      const state = useMediaOverlay()
      state.isPlaying.value = false
      audiobook().session.value = {}
      audiobook().status.value = 'ready'
      audiobook().isPlaying.value = true
      await wrapper.vm.$nextTick()
      expect(wrapper.element.ownerDocument.querySelector('[data-dock]')).toBeNull()

      audiobook().session.value = null
      state.isPlaying.value = true
      await wrapper.vm.$nextTick()
      state.isActive.value = false
      await wrapper.vm.$nextTick()
      expect(document.querySelector('[data-dock="pill"]')).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    }
  })

  it('shows a spinner on the play button while audio is loading', async () => {
    const wrapper = await startNarration()
    const playButton = () => wrapper.find('[data-dock="pill"] button')
    expect(playButton().attributes('aria-label')).toBe('Pause narration')

    waitingForAudio(useMediaOverlay()).value = true
    await wrapper.vm.$nextTick()

    expect(playButton().attributes('aria-label')).toBe('Loading narration audio')
    expect(playButton().find('.animate-spin').exists()).toBe(true)
  })

  it('stays off the page while the reader toolbars are hidden, unless something needs acting on', async () => {
    const wrapper = await startNarration()
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)

    useTtsMiniPlayerUi().setReaderFooterVisible(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)

    useMediaOverlay().isDetached.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)

    useMediaOverlay().isDetached.value = false
    useMediaOverlay().error.value = 'Failed to load clip'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('shows the pill with the toolbars hidden while a reloaded reader waits for play', async () => {
    const wrapper = await startNarration()
    useTtsMiniPlayerUi().setReaderFooterVisible(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)

    const state = useMediaOverlay()
    state.isPlaying.value = false
    state.isAwaitingPlay.value = true
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)
    expect(wrapper.find('[data-dock="pill"] button').attributes('aria-label')).toBe('Play narration')
  })

  it('stays out of the full audiobook player and comes back when it closes', async () => {
    const state = useMediaOverlay()
    const wrapper = await startNarration()
    state.isAwaitingPlay.value = true
    expect(state.pause).not.toHaveBeenCalled()
    const fullPlayer = mount({ setup: registerFullPlayer, template: '<div />' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock]').exists()).toBe(false)
    expect(state.pause).toHaveBeenCalledOnce()
    expect(state.isPlaying.value).toBe(false)

    fullPlayer.unmount()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)
    expect(state.isPlaying.value).toBe(false)
    expect(state.toggle).not.toHaveBeenCalled()
  })

  it('pauses narration that starts behind the full audiobook player, and nothing without narration', async () => {
    const state = useMediaOverlay()
    const wrapper = mountDock()
    mount({ setup: registerFullPlayer, template: '<div />' })
    await wrapper.vm.$nextTick()
    expect(state.pause).not.toHaveBeenCalled()

    state.isActive.value = true
    await wrapper.vm.$nextTick()
    expect(state.pause).toHaveBeenCalledOnce()
  })

  it("names the narrated book on the pill in another book's reader", async () => {
    const wrapper = await startNarration()
    const state = useMediaOverlay()
    state.currentBook.value = { title: 'The Way of Kings', author: 'Brandon Sanderson', coverUrl: null } as never
    expect(wrapper.find('[data-test="background-now-playing"]').exists()).toBe(false)

    state.isBackground.value = true
    await wrapper.vm.$nextTick()

    const nowPlaying = wrapper.find('[data-test="background-now-playing"]')
    expect(nowPlaying.text()).toContain('The Way of Kings')
    expect(nowPlaying.text()).toContain('Brandon Sanderson')
    await nowPlaying.trigger('click')
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)
    state.currentBook.value = null
  })

  it('shrinks the open full player back to the pill when narration moves to the background', async () => {
    const wrapper = await startNarration()
    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)

    useMediaOverlay().isBackground.value = true
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    expect(wrapper.find('[data-dock="pill"]').exists()).toBe(true)
  })

  it('starts as a pill that toggles playback without opening the full player', async () => {
    const wrapper = await startNarration()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    await wrapper.findAll('button')[0]!.trigger('click')

    expect(useMediaOverlay().toggle).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
  })

  it('expands to the full player and collapses on a tap outside it', async () => {
    const wrapper = await startNarration()

    await wrapper.findAll('button')[1]!.trigger('click')
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)

    wrapper.find('[data-test="inside"]').element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
  })

  it('keeps the player open when a tap outside only closes an open menu', async () => {
    const wrapper = await startNarration()
    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.appendChild(menu)

    document.documentElement.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    menu.remove()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)
  })

  it('collapses on a tap in the book but not when focus moves into a new chapter frame', async () => {
    const wrapper = await startNarration()
    await wrapper.findAll('button')[1]!.trigger('click')

    window.dispatchEvent(new Event('blur'))
    await new Promise((resolve) => setTimeout(resolve))
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)

    window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'foliate-click' } }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
  })

  it('keeps the pill while reading away from the narration and offers both ways back', async () => {
    const wrapper = await startNarration()

    useMediaOverlay().isDetached.value = true
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    await wrapper.find('[aria-label="Back to narration"]').trigger('click')
    await wrapper.find('[aria-label="Narrate from here"]').trigger('click')
    expect(useMediaOverlay().returnToNarration).toHaveBeenCalledOnce()
    expect(useMediaOverlay().narrateFromHere).toHaveBeenCalledOnce()
  })

  it('shows an error on the pill instead of opening the full player', async () => {
    const wrapper = await startNarration()

    useMediaOverlay().error.value = 'Audio failed'
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Open narration controls"]').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').text()).toBe('Audio failed')
  })

  it('minimises the full player while an error is showing', async () => {
    const wrapper = await startNarration()
    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    useMediaOverlay().error.value = 'Audio failed'
    await wrapper.vm.$nextTick()

    await wrapper.find('[data-narration-minimise]').trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('moves focus into the full player on open and back to the pill on minimise', async () => {
    const wrapper = await startNarration()

    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.find('[data-narration-minimise]').element)

    await wrapper.find('[data-narration-minimise]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.find('[aria-label="Open narration controls"]').element)
  })

  it('collapses on Escape unless a menu is open', async () => {
    const wrapper = await startNarration()
    await wrapper.find('[aria-label="Open narration controls"]').trigger('click')
    await flushPromises()

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.appendChild(menu)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(true)

    menu.remove()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[data-test="full-player"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.find('[aria-label="Open narration controls"]').element)
  })
  it('shows a restored session as a paused pill with the book and a play button', async () => {
    const wrapper = mountDock()
    const state = useMediaOverlay()
    state.currentBook.value = { title: 'Mistborn', author: 'Brandon Sanderson', coverUrl: null } as never
    state.isPlaying.value = false
    state.isBackground.value = true
    state.isActive.value = true
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="background-now-playing"]').text()).toContain('Mistborn')
    expect(wrapper.find('[aria-label="Play narration"]').exists()).toBe(true)
    await wrapper.find('[aria-label="Play narration"]').trigger('click')
    expect(state.toggle).toHaveBeenCalledOnce()
    state.currentBook.value = null
  })
})
