import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, reactive, ref } from 'vue'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { toast } from 'vue-sonner'
import TtsResumePrompt from '@/features/tts/components/TtsResumePrompt.vue'
import { useMediaOverlay } from './media-overlay/composables/useMediaOverlay'
import { forgetMediaOverlayPlaylist } from './media-overlay/lib/media-overlay-playlist'
import { MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS } from './media-overlay/lib/media-overlay-highlight'
import NewerPositionDialog from './epub/components/NewerPositionDialog.vue'
import ReaderFooter from './epub/components/ReaderFooter.vue'
import ReaderHeader from './epub/components/ReaderHeader.vue'
import SelectionPopup from './epub/components/SelectionPopup.vue'
import type { RelocateDetail } from './epub/composables/useFoliate'
import type { SelectionDetail } from './epub/composables/useFoliateSelection'
import ReaderView from './ReaderView.vue'

// Listening from the reader, from the header button to the saved position: the page engine, the
// server and the synthesized voice are stand-ins, everything between them is real.

const BOOK_ID = 5
const FILE_ID = 9

const foliate = vi.hoisted(() => ({ instance: null as unknown }))
const tts = vi.hoisted(() => ({
  player: null as unknown,
  bookPreferences: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  expanded: vi.fn<(...args: unknown[]) => void>(),
  footerVisible: vi.fn<(...args: unknown[]) => void>(),
}))
const route = vi.hoisted(() => ({ current: null as unknown as { params: Record<string, string>; query: Record<string, string> } }))
const routerReplace = vi.hoisted(() => vi.fn<(to: { query: Record<string, string> }) => Promise<void>>())
const server = vi.hoisted(() => ({
  fetchFileProgress: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  saveReadingProgress: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  api: vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
  tts: {
    getPosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    savePosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    deletePosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getChapterText: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getProviders: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getVoices: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  },
}))

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => route.current,
  useRouter: () => ({ back: vi.fn<(...args: unknown[]) => void>(), replace: routerReplace }),
}))
vi.mock('vue-sonner', () => ({
  toast: Object.assign(vi.fn<(...args: unknown[]) => void>(), {
    info: vi.fn<(...args: unknown[]) => void>(),
    error: vi.fn<(...args: unknown[]) => void>(),
    success: vi.fn<(...args: unknown[]) => void>(),
  }),
}))
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: server.api }))
vi.mock('@/lib/reading-progress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reading-progress')>()),
  fetchFileProgress: server.fetchFileProgress,
  saveReadingProgress: server.saveReadingProgress,
}))
vi.mock('@/features/tts/api/tts.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/tts/api/tts.api')>()),
  ...server.tts,
}))
vi.mock('@/features/tts/composables/useTtsPlayer', () => ({ useTtsPlayer: () => tts.player }))
vi.mock('@/features/tts/composables/useTtsMiniPlayerUi', () => ({
  useTtsMiniPlayerUi: () => ({ setExpanded: tts.expanded, setReaderFooterVisible: tts.footerVisible }),
}))
vi.mock('@/features/tts/composables/useTtsPreferences', async () => {
  const { ref } = await import('vue')
  return {
    useTtsPreferences: () => ({
      loadBookPreferences: tts.bookPreferences,
      loadUserPreferences: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
      defaultProviderId: ref(null),
      defaultVoiceId: ref(null),
      defaultSpeed: ref(null),
    }),
  }
})
vi.mock('./shared/composables/useReaderPageTitle', async () => {
  const { ref } = await import('vue')
  return { useReaderPageTitle: () => ref({ title: 'Carrie', authors: [{ name: 'Stephen King' }], coverSource: null }) }
})
vi.mock('./shared/composables/useReadingSession', async () => {
  const { ref } = await import('vue')
  return {
    useReadingSession: () => ({
      onActivity: vi.fn<(...args: unknown[]) => void>(),
      elapsedMinutes: ref(0),
      endSession: vi.fn<(...args: unknown[]) => void>(),
    }),
  }
})
vi.mock('./shared/composables/useWakeLock', () => ({ useWakeLock: vi.fn<(...args: unknown[]) => void>() }))
vi.mock('./epub/composables/useFoliate', () => ({
  useFoliate: (
    _container: unknown,
    onRelocate: FakeFoliate['relocate'],
    _onApplyStyles: unknown,
    _onMiddleTap: unknown,
    onChapterLoad: (doc: Document, view: HTMLElement) => void,
    canNavigate: () => boolean,
  ) => {
    const fake = foliate.instance as FakeFoliate
    fake.relocate = onRelocate
    fake.chapterLoad = onChapterLoad
    fake.canNavigate = canNavigate
    return fake.exposed
  },
}))

type SmilItem = { text: string }
class FakeMediaOverlay extends EventTarget {
  start = vi.fn<(index?: number, filter?: (item: SmilItem) => boolean) => Promise<boolean>>().mockResolvedValue(true)
  pause = vi.fn<(...args: unknown[]) => void>()
  resume = vi.fn<(...args: unknown[]) => void>()
  stop = vi.fn<(...args: unknown[]) => void>()
  next = vi.fn<(...args: unknown[]) => void>()
  prev = vi.fn<(...args: unknown[]) => void>()
  setRate = vi.fn<(...args: unknown[]) => void>()
  setVolume = vi.fn<(...args: unknown[]) => void>()

  speak(text: string, sectionIndex: number) {
    this.dispatchEvent(new CustomEvent('highlight', { detail: { text, sectionIndex } }))
  }
}

interface FakeFoliate {
  exposed: Record<string, unknown>
  relocate: (detail: RelocateDetail) => void
  chapterLoad: (doc: Document, view: HTMLElement) => void
  canNavigate: () => boolean
  select: (detail: SelectionDetail) => void
}

const CHAPTER = `<p id="p1"><span id="s1">One starts.</span> <span id="s2">One goes on.</span></p><p id="p2"><span id="s3">One ends.</span></p>`

function chapterDocument(): Document {
  const doc = document.implementation.createHTMLDocument('Chapter')
  doc.body.innerHTML = CHAPTER
  return doc
}

function rangeOver(doc: Document, from: string, to = from): Range {
  const range = doc.createRange()
  range.setStart(doc.getElementById(from)!.firstChild!, 0)
  const end = doc.getElementById(to)!.firstChild!
  range.setEnd(end, end.textContent!.length)
  return range
}

const playlist = (...sentences: [id: string, seconds: number][]) => ({
  resources: [{ size: 100 }],
  items: sentences.map(([textFragment, durationSeconds]) => ({ sectionIndex: 1, textHref: 'one.xhtml', textFragment, durationSeconds })),
})

function serve(narration: ReturnType<typeof playlist>) {
  server.api.mockImplementation(async (url, init) => {
    if (url === '/api/v1/reading-progress') return server.saveReadingProgress(JSON.parse(init!.body as string).writes[0])
    if (url.includes('/media-overlay')) return { ok: true, json: async () => narration }
    if (url.includes('/annotations')) return { ok: true, json: async () => ({ items: [], total: 0 }) }
    return { ok: true, json: async () => [] }
  })
}

const EMPTY_PROGRESS = {
  fileId: FILE_ID,
  percentage: 10,
  updatedAt: '2026-01-01T00:00:00.000Z',
  textUpdatedAt: '2026-01-01T00:00:00.000Z',
  narrationUpdatedAt: null,
  cfi: 'epubcfi(/6/4!/4/2)',
  pageNumber: null,
  positionSeconds: null,
  mediaOverlayFragment: null,
  mediaOverlaySectionIndex: null,
}

const visitActive = ref(false)
const KnowledgeHostStub = defineComponent({
  name: 'KnowledgeReaderHost',
  setup(_, { expose }) {
    expose({ visitActive, available: false, isOpen: false, toggle: () => {}, close: () => {} })
    return () => null
  },
})
let wrapper: VueWrapper
let engine: FakeFoliate
let overlay: FakeMediaOverlay
let open: ReturnType<typeof vi.fn>
let goToSection: ReturnType<typeof vi.fn>
let releaseNarration: ReturnType<typeof vi.fn>
let doc: Document
let overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
let player: {
  startPlayback: ReturnType<typeof vi.fn>
  stopPlayback: ReturnType<typeof vi.fn>
  primeAudioContext: ReturnType<typeof vi.fn>
  isActive: ReturnType<typeof ref<boolean>>
  currentBook: ReturnType<typeof ref<{ bookFileId: number; isTracked?: () => boolean } | null>>
  currentBlockIndex: ReturnType<typeof ref<number>>
  currentChapterIndex: ReturnType<typeof ref<number>>
  playbackState: ReturnType<typeof ref<string>>
}

const relocation = (overrides: Partial<RelocateDetail> = {}): RelocateDetail => ({
  reason: 'page',
  cfi: 'epubcfi(/6/4!/4/4)',
  fraction: 0.2,
  section: { current: 1, total: 3 },
  ...overrides,
})

/** Opens the reader on its second chapter. `narrated` gives the EPUB its own recording. */
async function openReader({ narrated = true, progress = {} }: { narrated?: boolean; progress?: Record<string, unknown> } = {}) {
  overlay = new FakeMediaOverlay()
  overlayer = { add: vi.fn<(...args: unknown[]) => void>(), remove: vi.fn<(...args: unknown[]) => void>() }
  doc = chapterDocument()
  const hasMediaOverlay = ref(false)
  const view = document.createElement('div')
  Object.assign(view, { renderer: { getContents: () => [{ index: 1, doc, overlayer }], scrollToAnchor: vi.fn<(...args: unknown[]) => void>() } })
  open = vi.fn<() => Promise<void>>(async () => {
    engine.chapterLoad(doc, view)
    view.dispatchEvent(new CustomEvent('relocate', { detail: { range: rangeOver(doc, 's2', 's3') } }))
    engine.relocate(relocation({ restoring: true, fraction: 0.1 }))
    hasMediaOverlay.value = narrated
  })
  goToSection = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined)
  releaseNarration = vi.fn<(...args: unknown[]) => unknown>(() => ({ mediaOverlay: overlay, resolveSectionIndex: () => 1, hasNarration: () => true }))
  engine = {
    relocate: () => {},
    chapterLoad: () => {},
    canNavigate: () => true,
    select: () => {},
    exposed: {
      loading: ref(false),
      error: ref(null),
      open,
      goTo: vi.fn<(...args: unknown[]) => Promise<{ index: number }>>().mockResolvedValue({ index: 1 }),
      goToFraction: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
      goToSection,
      getSectionFractions: () => [0, 0.1, 0.6, 1],
      getChapters: () => [],
      getLocationContext: vi.fn<(...args: unknown[]) => void>(),
      getRenderer: () => null,
      setMediaOverlayFollow: vi.fn<(...args: unknown[]) => void>(),
      resolveSectionIndex: () => 1,
      sectionHasMediaOverlay: () => true,
      releaseNarration,
      addAnnotation: vi.fn<(...args: unknown[]) => void>(),
      addAnnotations: vi.fn<(...args: unknown[]) => void>(),
      deleteAnnotation: vi.fn<(...args: unknown[]) => void>(),
      redrawAnnotation: vi.fn<(...args: unknown[]) => void>(),
      setTextSelectedHandler: (handler: FakeFoliate['select']) => (engine.select = handler),
      setSelectionInteractionStartHandler: vi.fn<(...args: unknown[]) => void>(),
      setAnnotationClickHandler: vi.fn<(...args: unknown[]) => void>(),
      setKeyInterceptor: vi.fn<(...args: unknown[]) => void>(),
      view: ref(view),
      bookLanguage: ref('en'),
      isFixedLayout: ref(false),
      hasMediaOverlay,
      getMediaOverlay: () => (narrated ? overlay : null),
      getMediaActiveClass: () => null,
    },
  }
  foliate.instance = engine
  server.fetchFileProgress.mockResolvedValue({ ...EMPTY_PROGRESS, ...progress })

  wrapper = shallowMount(ReaderView, { attachTo: document.body, global: { stubs: { teleport: true, KnowledgeReaderHost: KnowledgeHostStub } } })
  await flushPromises()
}

const listen = async () => {
  wrapper.findComponent(ReaderHeader).vm.$emit('startTts')
  await flushPromises()
}
const readFromHere = async (range: Range) => {
  engine.select({ text: range.toString(), cfi: 'epubcfi(/6/4!/4/2)', range, getAnchor: () => ({ x: 0, top: 0, bottom: 0 }) } as SelectionDetail)
  wrapper.findComponent(SelectionPopup).vm.$emit('readFromHere')
  await flushPromises()
}
const locked = () => wrapper.findComponent(ReaderFooter).props('navigationLocked')
/** The sentences the last start would have played, of those in the chapter. */
const acceptedBy = (filter: ((item: SmilItem) => boolean) | undefined) =>
  ['s1', 's2', 's3'].filter((id) => filter?.({ text: `one.xhtml#${id}` }) ?? true)
/** Narration is saved on an interval, text two seconds after the last move. */
const NARRATION_SAVE_MS = 15_000
const lastSave = () => server.saveReadingProgress.mock.lastCall?.[0]
const press = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))

beforeEach(() => {
  visitActive.value = false
  route.current = reactive({ params: { bookId: '5', fileId: '9' }, query: { format: 'epub' } })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  localStorage.clear()
  vi.clearAllMocks()
  forgetMediaOverlayPlaylist(FILE_ID)
  player = {
    startPlayback: vi.fn<(book: { bookFileId: number }) => Promise<void>>(async (book) => {
      player.currentBook.value = book
      player.isActive.value = true
      player.playbackState.value = 'playing'
    }),
    stopPlayback: vi.fn<() => void>(() => {
      player.isActive.value = false
      player.currentBook.value = null
    }),
    primeAudioContext: vi.fn<(...args: unknown[]) => void>(),
    isActive: ref<boolean>(false),
    currentBook: ref<{ bookFileId: number } | null>(null),
    currentBlockIndex: ref<number>(0),
    currentChapterIndex: ref<number>(1),
    playbackState: ref<string>('idle'),
  }
  tts.player = player
  server.saveReadingProgress.mockResolvedValue({ ok: true, headers: new Headers({ Date: new Date().toUTCString() }) })
  serve(playlist(['s1', 2], ['s2', 2], ['s3', 2]))
  server.tts.getPosition.mockResolvedValue(null)
  server.tts.deletePosition.mockResolvedValue(undefined)
  tts.bookPreferences.mockResolvedValue({ providerId: 'kokoro', voiceId: 'heart', speed: 1.25 })
  server.tts.getProviders.mockResolvedValue([])
  server.tts.getVoices.mockResolvedValue([])
})

afterEach(() => {
  useMediaOverlay().stop()
  wrapper.unmount()
  vi.useRealTimers()
})

describe("listening to the EPUB's own narration", () => {
  it('starts with the first sentence on the page and leaves the page free while it speaks', async () => {
    await openReader()
    expect(wrapper.findComponent(ReaderHeader).props()).toMatchObject({ isMediaOverlay: true, isTtsActive: false })
    expect(locked()).toBe(false)
    await listen()

    const [section, filter] = overlay.start.mock.lastCall!
    expect(section).toBe(1)
    expect(acceptedBy(filter)).toEqual(['s2', 's3'])
    expect(useMediaOverlay().currentBook.value).toMatchObject({ bookId: BOOK_ID, bookFileId: FILE_ID, title: 'Carrie', author: 'Stephen King' })
    expect(wrapper.findComponent(ReaderHeader).props('isTtsActive')).toBe(true)
    expect(locked()).toBe(false)
    expect(player.startPlayback).not.toHaveBeenCalled()
  })

  it('pauses and goes on with the same button, and with the space bar', async () => {
    await openReader()
    press(' ')
    expect(overlay.pause).not.toHaveBeenCalled()
    await listen()
    await listen()
    expect(overlay.start).toHaveBeenCalledOnce()
    expect(overlay.pause).toHaveBeenCalledOnce()
    expect(locked()).toBe(false)
    press(' ')
    expect(overlay.resume).toHaveBeenCalledOnce()
    press('ArrowRight')
    expect(overlay.next).toHaveBeenCalledOnce()
  })

  it('opens at the saved sentence, marks it, and goes on from it', async () => {
    await openReader({ progress: { mediaOverlayFragment: 'one.xhtml#s2', mediaOverlaySectionIndex: 1 } })
    expect(open).toHaveBeenCalledWith(
      BOOK_ID,
      FILE_ID,
      'epub',
      expect.objectContaining({ mediaOverlayFragment: 'one.xhtml#s2', mediaOverlaySectionIndex: 1 }),
    )
    const marked = () => [...doc.querySelectorAll(`.${CSS.escape(MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS)}`)].map(({ id }) => id)
    expect(marked()).toEqual(['s2'])

    await listen()
    expect(marked()).toEqual([])
    expect(overlay.start.mock.lastCall![0]).toBe(1)
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s2'])

    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    useMediaOverlay().stop()
    await nextTick()
    expect(marked()).toEqual(['s3'])
  })

  it('finds the sentence for a place saved only in seconds', async () => {
    await openReader({ progress: { positionSeconds: 3 } })
    await listen()
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s2'])
  })

  it("goes on from this device's own sentence when the server has no place at all", async () => {
    localStorage.setItem(`bo:mo-pos:${FILE_ID}`, JSON.stringify({ section: 1, fragment: 'one.xhtml#s3' }))
    await openReader({ progress: { percentage: 0, cfi: null } })
    await listen()
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s3'])
  })

  it('starts the chapter over when nothing on the page is narrated', async () => {
    await openReader()
    overlay.start.mockResolvedValue(false)
    await listen()
    expect(overlay.start.mock.calls).toEqual([[1, expect.any(Function)], [1]])
  })

  it('reads from a selected sentence', async () => {
    await openReader({ progress: { mediaOverlayFragment: 'one.xhtml#s1', mediaOverlaySectionIndex: 1 } })
    await readFromHere(rangeOver(doc, 's3'))
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s3'])
    expect(wrapper.findComponent(SelectionPopup).props('visible')).toBe(false)
  })

  it('saves the spoken sentence as narration, and a page turned by hand as text', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s3', 1)
    engine.relocate(relocation())
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3', sectionIndex: 1 } })
    expect(JSON.parse(localStorage.getItem(`bo:mo-pos:${FILE_ID}`)!)).toMatchObject({ section: 1, fragment: 'one.xhtml#s3' })

    useMediaOverlay().pause()
    engine.relocate(relocation({ fraction: 0.25 }))
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    expect(lastSave()).toMatchObject({ kind: 'narration' })

    expect(engine.canNavigate()).toBe(true)
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    engine.relocate(relocation({ fraction: 0.3 }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(lastSave()).toMatchObject({ kind: 'text', percentage: 30 })
    expect(lastSave()).not.toHaveProperty('narration')
  })

  it('lets the reader turn the page while it speaks, and leaves the view there', async () => {
    await openReader()
    await listen()
    expect(useMediaOverlay().isDetached.value).toBe(false)
    expect(engine.canNavigate()).toBe(true)
    expect(useMediaOverlay().isDetached.value).toBe(true)
    expect(overlay.pause).not.toHaveBeenCalled()
    expect(vi.mocked(toast.info).mock.calls.filter(([message]) => String(message).startsWith('Pause'))).toEqual([])
  })

  describe('when another device moved the narration back', () => {
    const movedBack = { positionSeconds: null, mediaOverlaySectionIndex: 1, percentage: 1, cfi: 'epubcfi(/6/2!/4/2)' }

    beforeEach(async () => {
      serve(playlist(['s1', 90], ['s3', 5]))
      await openReader()
      await listen()
      overlay.speak('one.xhtml#s3', 1)
      await nextTick()
      server.fetchFileProgress.mockResolvedValue({
        ...EMPTY_PROGRESS,
        ...movedBack,
        mediaOverlayFragment: 'one.xhtml#s1',
        narrationUpdatedAt: '2099-01-01T00:00:00.000Z',
      })
      await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
      await flushPromises()
    })

    it('pauses and asks, and goes on when the reader stays', async () => {
      const dialog = wrapper.findComponent(NewerPositionDialog)
      expect(dialog.props()).toMatchObject({ open: true, remotePercentage: 1 })
      expect(overlay.pause).toHaveBeenCalledOnce()
      dialog.vm.$emit('stay')
      await flushPromises()
      expect(overlay.resume).toHaveBeenCalledOnce()
      expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3' } })
    })

    it('gives way to the other place when the reader follows it', async () => {
      wrapper.findComponent(NewerPositionDialog).vm.$emit('follow')
      await flushPromises()
      expect(overlay.stop).toHaveBeenCalled()
      expect(engine.exposed.goTo).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)')
      expect(JSON.parse(localStorage.getItem(`bo:mo-pos:${FILE_ID}`)!)).toMatchObject({ fragment: 'one.xhtml#s1' })
    })
  })

  it('goes on in the background when the reader closes, and saves where it got to', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s2', 1)
    await nextTick()
    wrapper.unmount()
    expect(releaseNarration).toHaveBeenCalledOnce()
    expect(overlay.stop).not.toHaveBeenCalled()
    expect(useMediaOverlay()).toMatchObject({ isActive: { value: true }, isPlaying: { value: true }, isBackground: { value: true } })

    overlay.speak('one.xhtml#s3', 1)
    useMediaOverlay().pause()
    await flushPromises()
    expect(lastSave()).toMatchObject({ fileId: FILE_ID, kind: 'narration', narration: { fragment: 'one.xhtml#s3' } })
  })

  it('keeps saving in the background after another device moved the narration back', async () => {
    serve(playlist(['s1', 90], ['s2', 5], ['s3', 5]))
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s2', 1)
    await nextTick()
    wrapper.unmount()
    await flushPromises()
    server.fetchFileProgress.mockResolvedValue({
      ...EMPTY_PROGRESS,
      mediaOverlayFragment: 'one.xhtml#s1',
      mediaOverlaySectionIndex: 1,
      narrationUpdatedAt: '2099-01-01T00:00:00.000Z',
    })
    server.saveReadingProgress.mockClear()

    for (const [index, id] of ['s3', 's2'].entries()) {
      overlay.speak(`one.xhtml#${id}`, 1)
      await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
      await flushPromises()
      expect(server.saveReadingProgress).toHaveBeenCalledTimes(index + 1)
      expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: `one.xhtml#${id}` } })
    }
    expect(overlay.pause).not.toHaveBeenCalled()
  })

  it('stays paused in the background when the reader closes paused', async () => {
    await openReader()
    await listen()
    useMediaOverlay().pause()
    await nextTick()
    wrapper.unmount()
    expect(overlay.stop).not.toHaveBeenCalled()
    expect(useMediaOverlay()).toMatchObject({ isPlaying: { value: false }, isBackground: { value: true } })
  })

  it('goes on from the newer place when the book moved on elsewhere after a pause', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s1', 1)
    await nextTick()
    wrapper.unmount()
    useMediaOverlay().pause()
    await flushPromises()
    server.saveReadingProgress.mockClear()

    await vi.advanceTimersByTimeAsync(60_000)
    const narrationUpdatedAt = new Date().toISOString()
    await openReader({ progress: { mediaOverlayFragment: 'one.xhtml#s3', mediaOverlaySectionIndex: 1, narrationUpdatedAt } })
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    expect(server.saveReadingProgress).not.toHaveBeenCalled()

    await listen()
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s3'])
  })

  it('never saves a place from a peek, not even once its reader has closed', async () => {
    route.current.query.mode = 'peek'
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s2', 1)
    await nextTick()
    // The address changes before the reader it belonged to goes away.
    Object.assign(route.current, { params: { bookId: '5' }, query: {} })
    await nextTick()
    wrapper.unmount()

    overlay.speak('one.xhtml#s3', 1)
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    useMediaOverlay().pause()
    await flushPromises()
    expect(useMediaOverlay().isBackground.value).toBe(true)
    expect(server.saveReadingProgress).not.toHaveBeenCalled()
    expect(localStorage.getItem(`bo:mo-pos:${FILE_ID}`)).toBeNull()
  })

  it('saves from a peek once it is turned into reading', async () => {
    route.current.query.mode = 'peek'
    await openReader()
    await listen()
    route.current.query = { format: 'epub' }
    await nextTick()
    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3' } })
  })

  it('turns a peek into reading from the header, in place of the narration left in the background', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s1', 1)
    await nextTick()
    wrapper.unmount()
    await flushPromises()
    const background = overlay
    route.current.query = { format: 'epub', mode: 'peek' }
    routerReplace.mockImplementation(async ({ query }) => {
      route.current.query = query
    })
    await openReader()
    expect(background.stop).not.toHaveBeenCalled()
    server.saveReadingProgress.mockClear()

    wrapper.findComponent(ReaderHeader).vm.$emit('startReading')
    await flushPromises()
    expect(background.stop).toHaveBeenCalled()
    expect(useMediaOverlay().isActive.value).toBe(false)
    expect(server.saveReadingProgress).toHaveBeenCalledOnce()
    expect(lastSave()).toMatchObject({ kind: 'text' })
  })

  it('drops the paused sentence when the reader went back to earlier pages elsewhere', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    wrapper.unmount()
    useMediaOverlay().pause()
    await flushPromises()
    server.saveReadingProgress.mockClear()
    const later = (ms: number) => new Date(Date.now() + ms).toISOString()
    await openReader({
      progress: { mediaOverlayFragment: 'one.xhtml#s3', mediaOverlaySectionIndex: 1, narrationUpdatedAt: later(0), textUpdatedAt: later(60_000) },
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(server.saveReadingProgress).not.toHaveBeenCalled()
    expect(useMediaOverlay().isActive.value).toBe(false)
  })

  it('saves nothing of a passage listened to on a visit, and ends it with the visit', async () => {
    await openReader()
    visitActive.value = true
    await nextTick()
    await listen()
    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(useMediaOverlay().isTracked()).toBe(false)
    visitActive.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(useMediaOverlay().isActive.value).toBe(false)
    expect(server.saveReadingProgress).not.toHaveBeenCalled()
  })

  it('counts the narration a reload left waiting, also when it is played during a visit', async () => {
    const waiting = { userId: 1, book: { bookId: BOOK_ID, bookFileId: FILE_ID, title: 'Book' }, fragment: 'one.xhtml#s1', sectionIndex: 1, rate: 1 }
    sessionStorage.setItem('bookorbit.narration.background', JSON.stringify({ ...waiting, trackingEnabled: true, heardAt: Date.now() }))
    useMediaOverlay().restoreBackground(1)
    await openReader()
    await flushPromises()
    visitActive.value = true
    await nextTick()
    useMediaOverlay().toggle()
    await flushPromises()
    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    expect(useMediaOverlay().isTracked()).toBe(true)

    visitActive.value = false
    await nextTick()
    expect(useMediaOverlay().isActive.value).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3' } })
  })

  it('keeps an old sentence that could not be saved from going over a newer place', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s1', 1)
    await nextTick()
    wrapper.unmount()
    server.saveReadingProgress.mockRejectedValue(new Error('offline'))
    server.fetchFileProgress.mockRejectedValue(new Error('offline'))
    useMediaOverlay().pause()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)

    server.saveReadingProgress.mockReset().mockResolvedValue({ ok: true, headers: new Headers() })
    server.fetchFileProgress.mockResolvedValue({
      ...EMPTY_PROGRESS,
      mediaOverlayFragment: 'one.xhtml#s3',
      narrationUpdatedAt: new Date().toISOString(),
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.saveReadingProgress).not.toHaveBeenCalled()
  })

  it('saves a sentence late when nothing newer came in between', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s1', 1)
    await nextTick()
    wrapper.unmount()
    server.saveReadingProgress.mockRejectedValueOnce(new Error('offline'))
    useMediaOverlay().pause()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(server.saveReadingProgress).toHaveBeenCalledTimes(2)
    expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s1' } })
  })

  it('is not driven by another book narrating in the background', async () => {
    await openReader()
    const other = new FakeMediaOverlay()
    const otherBook = { bookId: 77, bookFileId: 78, title: 'Other', author: '', coverUrl: null, totalChapters: 1 }
    await useMediaOverlay().start(other as never, vi.fn<() => void>(), otherBook)
    other.speak('other.xhtml#x9', 4)
    await nextTick()
    engine.relocate(relocation({ fraction: 0.3 }))
    await vi.advanceTimersByTimeAsync(NARRATION_SAVE_MS)
    expect(wrapper.findComponent(ReaderHeader).props('isTtsActive')).toBe(false)
    expect(lastSave()).toMatchObject({ kind: 'text', percentage: 30 })
    press('ArrowRight')
    expect(other.next).not.toHaveBeenCalled()

    await listen()
    expect(other.stop).toHaveBeenCalled()
    expect(useMediaOverlay().currentBook.value).toMatchObject({ bookFileId: FILE_ID })
  })
})

describe('listening to a synthesized voice', () => {
  const started = () => player.startPlayback.mock.lastCall!
  const highlighted = () => (overlayer.add.mock.lastCall?.[1] as Range | undefined)?.toString().trim()

  it('starts with the first paragraph on the page, in the chosen voice', async () => {
    await openReader({ narrated: false })
    expect(wrapper.findComponent(ReaderHeader).props()).toMatchObject({ isTtsAvailable: true, isMediaOverlay: false })
    await listen()
    expect(player.primeAudioContext).toHaveBeenCalled()
    const [book, provider, voice, speed, , chapter, block] = started()
    expect(book).toMatchObject({ bookId: BOOK_ID, bookFileId: FILE_ID, title: 'Carrie', totalChapters: 3 })
    expect([provider, voice, speed, chapter, block]).toEqual(['kokoro', 'heart', 1.25, 1, 0])
    expect(locked()).toBe(true)
    expect(engine.canNavigate()).toBe(false)
    expect(toast.info).toHaveBeenCalledWith('Pause TTS playback to navigate pages.')

    server.tts.getChapterText.mockResolvedValue({ sentences: [{ text: 'One starts.' }] })
    await expect(started()[4](2)).resolves.toEqual(['One starts.'])
    expect(server.tts.getChapterText).toHaveBeenCalledWith(FILE_ID, 2)
  })

  it('tells the player when it speaks in a peek', async () => {
    route.current.query.mode = 'peek'
    await openReader({ narrated: false })
    await listen()
    const isTracked = (started()[0] as { isTracked: () => boolean }).isTracked
    expect(isTracked()).toBe(false)
    route.current.query = { format: 'epub' }
    expect(isTracked()).toBe(true)
  })

  it("ends a peek's voice before the book is opened to read, and leaves a real one speaking", async () => {
    player.currentBook.value = { bookFileId: FILE_ID, isTracked: () => true }
    player.isActive.value = true
    await openReader({ narrated: false })
    expect(player.stopPlayback).not.toHaveBeenCalled()
    wrapper.unmount()

    player.currentBook.value = { bookFileId: FILE_ID, isTracked: () => false }
    await openReader({ narrated: false })
    expect(player.stopPlayback).toHaveBeenCalledOnce()
    player.currentChapterIndex.value = 2
    await nextTick()
    expect(goToSection).not.toHaveBeenCalled()
  })

  it('only opens the player when it is already speaking', async () => {
    await openReader({ narrated: false })
    await listen()
    await listen()
    expect(player.startPlayback).toHaveBeenCalledOnce()
    expect(tts.expanded).toHaveBeenCalledWith(true)
  })

  it('uses the first provider and voice the server has when none was chosen, and says when it has none', async () => {
    tts.bookPreferences.mockResolvedValue({ providerId: null, voiceId: null, speed: null })
    await openReader({ narrated: false })
    await listen()
    expect(toast.error).toHaveBeenCalledWith('No TTS voices are available for the selected provider')
    expect(player.startPlayback).not.toHaveBeenCalled()

    server.tts.getProviders.mockResolvedValue([{ id: 'first' }])
    server.tts.getVoices.mockResolvedValue([{ id: 'alloy' }])
    await listen()
    expect(started().slice(1, 4)).toEqual(['first', 'alloy', 1])
  })

  it('reads from the selected paragraph', async () => {
    await openReader({ narrated: false })
    await readFromHere(rangeOver(doc, 's3'))
    expect(started().slice(5)).toEqual([1, 1])
  })

  it('keeps the spoken paragraph highlighted and follows the voice into the next chapter', async () => {
    await openReader({ narrated: false })
    await listen()
    player.currentBlockIndex.value = 1
    await nextTick()
    expect(highlighted()).toBe('One ends.')
    player.currentChapterIndex.value = 2
    player.currentBlockIndex.value = 0
    await nextTick()
    expect(goToSection).toHaveBeenCalledWith(2)
  })

  describe('with a saved place', () => {
    beforeEach(async () => {
      server.tts.getPosition.mockResolvedValue({ cfi: 'tts:1:1', chapterIndex: 1 })
      await openReader({ narrated: false })
      await flushPromises()
    })

    it('marks it on opening, and asks before starting', async () => {
      expect(highlighted()).toBe('One ends.')
      await listen()
      expect(player.startPlayback).not.toHaveBeenCalled()
      expect(wrapper.findComponent(TtsResumePrompt).props('chapterIndex')).toBe(1)
    })

    it('goes on from it', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('resume')
      await flushPromises()
      expect(started().slice(5)).toEqual([1, 1])
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
    })

    it('starts from the page instead', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('playFromHere')
      await flushPromises()
      expect(started().slice(5)).toEqual([1, 0])
    })

    it('forgets it', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('clearSavedPosition')
      await flushPromises()
      expect(server.tts.deletePosition).toHaveBeenCalledWith(FILE_ID)
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
      expect(overlayer.remove).toHaveBeenCalled()
    })

    it('closes the question', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('cancel')
      await nextTick()
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
    })
  })
})
