import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { FoliateMediaOverlay } from '@/features/reader/epub/composables/useFoliate'
import type { TtsCurrentBook } from '@/features/tts/lib/tts-state'
import { useMediaOverlay } from './useMediaOverlay'
import { useReaderNarrationHandoff, type ReaderNarrationHandoffDeps } from './useReaderNarrationHandoff'

vi.mock('../lib/headless-narration', () => ({ openHeadlessNarration: vi.fn<() => Promise<unknown>>() }))

const book: TtsCurrentBook = { bookId: 1, bookFileId: 2, title: 'Test Book', author: null, coverUrl: null, totalChapters: 5 }

function fakeMediaOverlay() {
  const mo = new EventTarget() as FoliateMediaOverlay
  mo.start = vi.fn<FoliateMediaOverlay['start']>().mockResolvedValue(true)
  mo.pause = vi.fn<() => void>()
  mo.resume = vi.fn<() => void>()
  mo.stop = vi.fn<() => void>()
  mo.next = vi.fn<() => void>()
  mo.prev = vi.fn<() => void>()
  mo.setRate = vi.fn<(rate: number) => void>()
  mo.setVolume = vi.fn<(volume: number) => void>()
  return mo
}

function backgroundNarration({ tracked = true } = {}) {
  const mo = fakeMediaOverlay()
  const discard = vi.fn<() => void>()
  const player = useMediaOverlay()
  player.start(mo, () => undefined, book, undefined, { trackingEnabled: tracked })
  mo.dispatchEvent(new CustomEvent('highlight', { detail: { text: 'c2.xhtml#s9', sectionIndex: 2 } }))
  player.handOff({ saveProgress: vi.fn<() => void>(), flush: vi.fn<() => void>(), release: vi.fn<() => void>(), discard }, mo, tracked)
  return { mo, player, discard }
}

function mountHandoff(overrides: Partial<ReaderNarrationHandoffDeps> = {}) {
  const deps: ReaderNarrationHandoffDeps = {
    fileId: book.bookFileId,
    isPeek: ref(false),
    isNarratingHere: ref(false),
    isMediaOverlayAvailable: ref(true),
    chapters: ref([]),
    releaseNarration: () => null,
    progress: {
      setMediaOverlayProgress: vi.fn<() => void>(),
      flush: vi.fn<() => void>(),
      movedSince: () => false,
      cancelScheduledSave: vi.fn<() => void>(),
    },
    saveNarrationPos: vi.fn<() => void>(),
    bookDetailsLoaded: () => Promise.resolve(),
    buildTtsBook: () => Promise.resolve(book),
    beginNarration: vi.fn<ReaderNarrationHandoffDeps['beginNarration']>().mockResolvedValue(undefined),
    adoptRate: vi.fn<() => void>(),
    ...overrides,
  }
  let handoff!: ReturnType<typeof useReaderNarrationHandoff>
  const wrapper = mount(
    defineComponent({
      setup() {
        handoff = useReaderNarrationHandoff(deps)
        return () => null
      },
    }),
  )
  return { deps, wrapper, handoff }
}

describe('useReaderNarrationHandoff', () => {
  beforeEach(() => {
    useMediaOverlay().stop()
  })

  it('leaves the background narration playing when the reader unmounts before it commits', async () => {
    const { mo } = backgroundNarration()
    let finishDetails!: () => void
    const { wrapper, handoff, deps } = mountHandoff({ bookDetailsLoaded: () => new Promise<void>((resolve) => (finishDetails = resolve)) })

    const resuming = handoff.resumeHandedOffNarration()
    wrapper.unmount()
    finishDetails()
    await resuming

    expect(mo.stop).not.toHaveBeenCalled()
    expect(useMediaOverlay().isBackground.value).toBe(true)
    expect(useMediaOverlay().isPlaying.value).toBe(true)
    expect(deps.beginNarration).not.toHaveBeenCalled()
  })

  it('restarts a playing background narration in the reader at the reached sentence', async () => {
    backgroundNarration()
    const { handoff, deps } = mountHandoff()

    await handoff.resumeHandedOffNarration()

    expect(deps.beginNarration).toHaveBeenCalledWith(2, expect.any(Function))
    expect(deps.progress.setMediaOverlayProgress).toHaveBeenCalledWith('c2.xhtml#s9', 2)
  })

  it('hands the running engine to the app when the reader closes', () => {
    const mo = fakeMediaOverlay()
    useMediaOverlay().start(mo, () => undefined, book)
    const { wrapper } = mountHandoff({
      isNarratingHere: ref(true),
      releaseNarration: () => ({ mediaOverlay: mo, resolveSectionIndex: () => 0, hasNarration: () => true }),
    })

    wrapper.unmount()

    expect(useMediaOverlay().isBackground.value).toBe(true)
    expect(mo.stop).not.toHaveBeenCalled()
  })

  it('leaves the place alone when the book moved on elsewhere after the narration was paused', async () => {
    const { mo, player, discard } = backgroundNarration()
    player.pause()
    const movedSince = vi.fn<(at: number, fragment: string) => boolean>(() => true)
    const { handoff, deps } = mountHandoff({
      progress: { setMediaOverlayProgress: vi.fn<() => void>(), flush: vi.fn<() => void>(), movedSince, cancelScheduledSave: vi.fn<() => void>() },
    })

    await handoff.resumeHandedOffNarration()

    expect(movedSince.mock.lastCall![0]).toBeGreaterThan(Date.now() - 5_000)
    expect(deps.progress.setMediaOverlayProgress).not.toHaveBeenCalled()
    expect(deps.saveNarrationPos).not.toHaveBeenCalled()
    expect(discard).toHaveBeenCalled()
    expect(mo.stop).toHaveBeenCalled()
    expect(player.isActive.value).toBe(false)
  })

  it('takes the paused narration as the place when nothing moved since', async () => {
    const { player } = backgroundNarration()
    player.pause()
    const { handoff, deps } = mountHandoff()

    await handoff.resumeHandedOffNarration()

    expect(deps.progress.setMediaOverlayProgress).toHaveBeenCalledWith('c2.xhtml#s9', 2)
    expect(player.isActive.value).toBe(false)
  })

  it('goes on with a playing narration although another device moved the book', async () => {
    backgroundNarration()
    const { handoff, deps } = mountHandoff({
      progress: {
        setMediaOverlayProgress: vi.fn<() => void>(),
        flush: vi.fn<() => void>(),
        movedSince: () => true,
        cancelScheduledSave: vi.fn<() => void>(),
      },
    })

    await handoff.resumeHandedOffNarration()

    expect(deps.beginNarration).toHaveBeenCalledWith(2, expect.any(Function))
  })

  it("ends a peek's narration instead of taking its place when the book is opened to read", async () => {
    const { mo } = backgroundNarration({ tracked: false })
    const { handoff, deps } = mountHandoff()

    await handoff.resumeHandedOffNarration()

    expect(mo.stop).toHaveBeenCalled()
    expect(deps.progress.setMediaOverlayProgress).not.toHaveBeenCalled()
    expect(deps.saveNarrationPos).not.toHaveBeenCalled()
    expect(deps.beginNarration).not.toHaveBeenCalled()
  })

  it('leaves the real narration playing when the book is only peeked at', async () => {
    const { mo, player } = backgroundNarration()
    const { handoff, deps } = mountHandoff({ isPeek: ref(true) })

    await handoff.resumeHandedOffNarration()

    expect(mo.stop).not.toHaveBeenCalled()
    expect(player.isBackground.value).toBe(true)
    expect(deps.beginNarration).not.toHaveBeenCalled()
  })

  it('saves nothing for narration handed over by a peek', () => {
    const mo = fakeMediaOverlay()
    useMediaOverlay().start(mo, () => undefined, book, undefined, { trackingEnabled: false })
    const { wrapper, deps } = mountHandoff({
      isPeek: ref(true),
      isNarratingHere: ref(true),
      releaseNarration: () => ({ mediaOverlay: mo, resolveSectionIndex: () => 0, hasNarration: () => true }),
    })
    wrapper.unmount()

    mo.dispatchEvent(new CustomEvent('highlight', { detail: { text: 'c2.xhtml#s10', sectionIndex: 2 } }))

    expect(useMediaOverlay().isPlaying.value).toBe(true)
    expect(deps.progress.setMediaOverlayProgress).not.toHaveBeenCalled()
  })
})
