import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { useMediaOverlay } from '@/features/reader/media-overlay/composables/useMediaOverlay'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import { useAudiobookPlayer } from '../../composables/useAudiobookPlayer'
import { setNowPlayingClearance } from '../../composables/useNowPlayingSlot'
import NowPlayingSlot from '../NowPlayingSlot.vue'
import PlayerDock from '../PlayerDock.vue'

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<() => void>() }) }))
vi.mock('../../composables/useAudiobookUpNext', async () => {
  const { ref } = await import('vue')
  return { useAudiobookUpNext: () => ({ items: ref([]) }) }
})
vi.mock('../../composables/useJumpUndoToast', () => ({ useJumpUndoToast: vi.fn<() => void>() }))
vi.mock('../../composables/useAudiobookPlayer', async () => {
  const { ref } = await import('vue')
  const player = {
    session: ref<object | null>(null),
    status: ref('idle'),
    isPlaying: ref(false),
    isBuffering: ref(false),
    errorCode: ref(null),
    chapter: ref(null),
    chapterElapsed: ref(0),
    chapterLength: ref(0),
    chapterLeftWall: ref(0),
    bookLeftWall: ref(0),
    peek: ref(false),
    skipBackSeconds: ref(15),
    skipForwardSeconds: ref(30),
    restore: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }
  return { useAudiobookPlayer: () => player }
})
vi.mock('@/features/tts/composables/useTtsPlayer', async () => {
  const { ref } = await import('vue')
  const tts = { playbackState: ref('idle') }
  return { useTtsPlayer: () => tts }
})
vi.mock('@/features/reader/media-overlay/composables/useMediaOverlay', async () => {
  const { ref } = await import('vue')
  const narration = { isActive: ref(false), isPlaying: ref(false) }
  return { useMediaOverlay: () => narration }
})

const audiobook = useAudiobookPlayer() as unknown as {
  session: Ref<object | null>
  status: Ref<string>
  isPlaying: Ref<boolean>
  restore: ReturnType<typeof vi.fn>
}
const tts = useTtsPlayer() as unknown as { playbackState: Ref<string> }
const narration = useMediaOverlay() as unknown as { isActive: Ref<boolean>; isPlaying: Ref<boolean> }

type Player = 'audiobook' | 'tts' | 'read-along'

const activate: Record<Player, () => void> = {
  audiobook: () => {
    audiobook.session.value = { bookId: 1, fileId: 2, title: 'Mistborn', format: 'm4b' }
    audiobook.status.value = 'ready'
  },
  tts: () => (tts.playbackState.value = 'paused'),
  'read-along': () => (narration.isActive.value = true),
}
const play: Record<Player, () => void> = {
  audiobook: () => (audiobook.isPlaying.value = true),
  tts: () => (tts.playbackState.value = 'playing'),
  'read-along': () => (narration.isPlaying.value = true),
}

const stubs = {
  PlayerChapterBar: true,
  PlayerTransport: true,
  RemoteButton: true,
  SkipButton: true,
  SleepControl: true,
  SpeedControl: true,
  UpNextList: true,
  VolumeControl: true,
  Popover: true,
  TtsMiniPlayer: { template: '<div data-testid="tts-bar" />' },
  MediaOverlayMiniPlayer: { template: '<div data-testid="read-along-bar" />' },
}

const COMBINATIONS: Player[][] = [
  ['audiobook'],
  ['tts'],
  ['read-along'],
  ['audiobook', 'tts'],
  ['audiobook', 'read-along'],
  ['tts', 'read-along'],
  ['audiobook', 'tts', 'read-along'],
]
const BAR: Record<Player, string> = { audiobook: 'audiobook-dock', tts: 'tts-bar', 'read-along': 'read-along-bar' }

enableAutoUnmount(afterEach)

function clearance() {
  return document.documentElement.style.getPropertyValue('--now-playing-clearance')
}

describe('NowPlayingSlot', () => {
  beforeEach(() => {
    audiobook.session.value = null
    audiobook.status.value = 'idle'
    audiobook.isPlaying.value = false
    audiobook.restore.mockClear()
    tts.playbackState.value = 'idle'
    narration.isActive.value = false
    narration.isPlaying.value = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function bars(wrapper: ReturnType<typeof mount>) {
    return Object.values(BAR).filter((id) => wrapper.find(`[data-testid="${id}"]`).exists())
  }

  it('shows nothing, but still restores the last audiobook, while nothing is active', () => {
    const wrapper = mount(NowPlayingSlot, { global: { stubs } })
    expect(bars(wrapper)).toEqual([])
    expect(audiobook.restore).toHaveBeenCalledOnce()
  })

  it.each(COMBINATIONS.flatMap((active) => active.map((last) => [active.join(' + '), last, active] as const)))(
    'shows one bar with %s active when %s played last',
    async (_label, last, active) => {
      const wrapper = mount(NowPlayingSlot, { global: { stubs } })
      for (const player of active) activate[player]()
      play[last]()
      await flushPromises()

      expect(bars(wrapper)).toEqual([BAR[last]])
    },
  )

  it('restores the last audiobook even when a narration session holds the bar', () => {
    narration.isActive.value = true
    const wrapper = mount(NowPlayingSlot, { global: { stubs } })
    expect(bars(wrapper)).toEqual([BAR['read-along']])
    expect(audiobook.restore).toHaveBeenCalledOnce()
  })

  describe('clearance', () => {
    let resize: () => void
    let slotHeight: number

    beforeEach(() => {
      slotHeight = 0
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resize = callback
          }
          observe() {}
          disconnect() {}
        },
      )
      // Only the slot has a settled box; a bar measured mid-transition sits almost below the window.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const isSlot = this.classList.contains('now-playing-slot')
        const height = isSlot ? slotHeight : 60
        return { height, top: window.innerHeight - (isSlot ? slotHeight : 12) } as DOMRect
      })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    function mountSlot() {
      return mount(NowPlayingSlot, { attachTo: document.body, global: { stubs } })
    }

    it('measures the slot rather than a bar that is still sliding in', async () => {
      mountSlot()
      slotHeight = 76
      activate.audiobook()
      await flushPromises()

      expect(clearance()).toBe('88px')
    })

    it('keeps the clearance of the read-along bar when the hidden audiobook bar clears it', async () => {
      mountSlot()
      slotHeight = 70
      activate['read-along']()
      play['read-along']()
      await flushPromises()
      resize()
      expect(clearance()).toBe('82px')

      setNowPlayingClearance(null)
      expect(clearance()).toBe('82px')
    })

    it('is zero for an empty slot, which has no padding, and once the shell is gone', async () => {
      const wrapper = mountSlot()
      setNowPlayingClearance(null)
      expect(clearance()).toBe('0px')
      expect(wrapper.classes().filter((name) => /^p[tb]-/.test(name))).toEqual([])

      slotHeight = 76
      activate.audiobook()
      await flushPromises()
      expect(clearance()).toBe('88px')
      wrapper.unmount()
      expect(clearance()).toBe('0px')
    })
  })

  it('hides a leaving bar at once only when another player takes over', async () => {
    const hidden = ['[&>.dock-leave-active]:hidden', '[&>.slide-up-leave-active]:hidden']
    const wrapper = mount(NowPlayingSlot, { global: { stubs } })
    activate.audiobook()
    activate.tts()
    play.audiobook()
    await flushPromises()

    audiobook.session.value = null
    await flushPromises()
    expect(wrapper.classes()).toEqual(expect.arrayContaining(hidden))

    tts.playbackState.value = 'idle'
    await flushPromises()
    expect(wrapper.classes()).not.toEqual(expect.arrayContaining([hidden[0]]))
  })

  it('hides the floating audiobook bar on reader pages while narration holds the bottom edge', async () => {
    const wrapper = mount(PlayerDock, { props: { floating: true }, global: { stubs } })
    activate.audiobook()
    play.audiobook()
    await flushPromises()
    expect(wrapper.find('[data-testid="audiobook-dock"]').exists()).toBe(true)

    activate['read-along']()
    play['read-along']()
    await flushPromises()
    expect(wrapper.find('[data-testid="audiobook-dock"]').exists()).toBe(false)
  })
})
