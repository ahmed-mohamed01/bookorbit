import { computed, onUnmounted, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { AudioReaderSettings, BookDetail, EpubReaderSettings } from '@bookorbit/types'
import { useTtsKeyboard } from '@/features/tts/composables/useTtsKeyboard'
import type { TtsCurrentBook } from '@/features/tts/lib/tts-state'
import type { FoliateMediaOverlay, FoliateRenderer, MediaOverlayFollowDecider, ReleasedNarration } from '../../epub/composables/useFoliate'
import type { TocItem } from '../../epub/composables/useToc'
import type { ListenSource, RelocationSource } from '../../listen/listen-source'
import { loadNarrationPlace, saveNarrationPlace } from '../../listen/narration-place'
import type { useReaderProgress } from '../../shared/composables/useReaderProgress'
import { useReaderDefaultSettings, type useReaderSettings } from '../../shared/composables/useReaderSettings'
import { decideNarrationFollow, isNarrationInView } from '../lib/media-overlay-follow'
import { injectMediaOverlayHighlightCss, MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS } from '../lib/media-overlay-highlight'
import { mediaOverlayEntriesOverlapping } from '../lib/media-overlay-range'
import { mediaOverlayFragmentSeconds, resolveMediaOverlayResume, type MediaOverlayResumePosition } from '../lib/media-overlay-resume'
import { startMediaOverlayWithFallback } from '../lib/media-overlay-start'
import { useMediaOverlay } from './useMediaOverlay'
import { useMediaOverlayFollow } from './useMediaOverlayFollow'
import { useMediaOverlayPlaylist } from './useMediaOverlayPlaylist'
import { registerNarrationChapters } from './useNarrationChapters'
import { registerNarrationReader } from './useNarrationReaderLayer'
import { useReaderNarrationHandoff } from './useReaderNarrationHandoff'

interface BackgroundNarrationOptions {
  bookId: number
  fileId: number
  isEpub: boolean
  hasMediaOverlay: Readonly<Ref<boolean>>
  getMediaOverlay: () => FoliateMediaOverlay | null
  getMediaActiveClass: () => string | null
  getVisibleRange: () => Range | null
  progress: ReturnType<typeof useReaderProgress>
  describeBook: () => TtsCurrentBook | null
  /** Closes what covers the page before the voice starts. */
  clearPage: () => void
  trackingEnabled: Readonly<Ref<boolean>>
  /** Unlike `trackingEnabled`, not set by a visit to another passage, which the voice does not join. */
  isPeek: Readonly<Ref<boolean>>
  bookMeta: Readonly<Ref<BookDetail | null>>
  bookSettings: ReturnType<typeof useReaderSettings>
  chapters: Readonly<Ref<TocItem[]>>
  goTo: (target: string) => Promise<unknown> | undefined
  getRenderer: () => FoliateRenderer | null
  setMediaOverlayFollow: (decider: MediaOverlayFollowDecider | null) => void
  resolveSectionIndex: (target: string) => number | null
  sectionHasMediaOverlay: (index: number) => boolean
  releaseNarration: () => ReleasedNarration | null
}

// Warming repeats cheaply: a file already warm is only re-pointed.
const PREPARE_DELAY_MS = 1000
// The page title fetches the book; a failed fetch leaves it null, so the wait is bounded.
const BOOK_DETAILS_WAIT_MS = 5_000

/**
 * Fork: takes the place of upstream's `useEmbeddedNarration`, with the same return shape. The
 * recording goes on when its reader closes and is taken back by the next one, and the reader may
 * turn pages while it speaks.
 */
export function useBackgroundNarration({
  bookId,
  fileId,
  isEpub,
  hasMediaOverlay,
  getMediaOverlay,
  getMediaActiveClass,
  getVisibleRange,
  progress,
  describeBook,
  clearPage,
  trackingEnabled,
  isPeek,
  bookMeta,
  bookSettings,
  chapters,
  goTo,
  getRenderer,
  setMediaOverlayFollow,
  resolveSectionIndex,
  sectionHasMediaOverlay,
  releaseNarration,
}: BackgroundNarrationOptions) {
  const { t } = useI18n()
  const mediaOverlay = useMediaOverlay()
  const { allowsNarration, load: loadPlaylist } = useMediaOverlayPlaylist(bookId, fileId)
  const { sectionIndex } = progress
  let startId = 0
  // Started from a passage the reader only visits, so it saves nothing and ends with the visit.
  let isVisiting = false

  registerNarrationReader(fileId)

  const isAvailable = computed(() => isEpub && hasMediaOverlay.value && allowsNarration.value === true)
  const isAbsent = computed(() => !hasMediaOverlay.value || allowsNarration.value === false)
  // Another book can still be narrating in the background, and that must not drive this reader.
  const isNarratingHere = computed(
    () => mediaOverlay.isActive.value && !mediaOverlay.isBackground.value && mediaOverlay.currentBook.value?.bookFileId === fileId,
  )
  const isSpeakingHere = computed(() => isNarratingHere.value && mediaOverlay.isPlaying.value)

  useTtsKeyboard(() => isNarratingHere.value, {
    togglePlayPause: mediaOverlay.toggle,
    prevBlock: mediaOverlay.prevSentence,
    nextBlock: mediaOverlay.nextSentence,
    increaseSpeed: mediaOverlay.increaseRate,
    decreaseSpeed: mediaOverlay.decreaseRate,
  })

  watch(hasMediaOverlay, (available) => {
    if (available && isEpub) void loadPlaylist()
  })

  function prepare() {
    return isEpub && hasMediaOverlay.value && allowsNarration.value === null ? loadPlaylist() : undefined
  }

  // ---- The saved place ------------------------------------------------------------------------------

  // A paused narration can still finish loading its page. Keep its relocations separate from
  // reading progress until the reader explicitly navigates, rather than relying on playback state.
  let relocatedBy: RelocationSource = 'text'

  watch(isSpeakingHere, (speaking, wasSpeaking) => {
    if (speaking) relocatedBy = 'narration'
    // Narration is saved on an interval, so a pause or stop saves where it ended.
    else if (wasSpeaking) progress.flush()
  })

  function pageTurnedByHand() {
    if (isNarratingHere.value) mediaOverlay.detach()
    relocatedBy = 'text'
  }

  /** Keeps the place on this device, unless the book is only peeked at. */
  function rememberPlace(place: MediaOverlayResumePosition) {
    if (trackingEnabled.value) saveNarrationPlace(fileId, place)
  }

  function getSavedPlace(): MediaOverlayResumePosition | null {
    if (progress.mediaOverlayFragment.value && progress.mediaOverlaySectionIndex.value !== null) {
      return { section: progress.mediaOverlaySectionIndex.value, fragment: progress.mediaOverlayFragment.value }
    }
    return null
  }

  function hasAnyServerProgress(): boolean {
    return (
      !!progress.cfi.value ||
      progress.pageNumber.value != null ||
      progress.percentage.value > 0 ||
      (progress.positionSeconds.value != null && progress.positionSeconds.value > 0) ||
      !!progress.mediaOverlayFragment.value ||
      progress.mediaOverlaySectionIndex.value != null
    )
  }

  async function resolveSavedPlace(): Promise<MediaOverlayResumePosition | null> {
    const current = getSavedPlace()
    if (current) return current

    if (progress.mediaOverlayFragment.value || (progress.positionSeconds.value != null && progress.positionSeconds.value > 0)) {
      const playlist = await loadPlaylist()
      if (playlist) {
        const resolved = resolveMediaOverlayResume(playlist, {
          fragment: progress.mediaOverlayFragment.value,
          sectionIndex: progress.mediaOverlaySectionIndex.value,
          positionSeconds: progress.positionSeconds.value,
        })
        if (resolved) {
          progress.setMediaOverlayProgress(resolved.fragment, resolved.section, progress.positionSeconds.value)
          rememberPlace(resolved)
          return resolved
        }
      }
    }

    if (hasAnyServerProgress()) return null

    const local = loadNarrationPlace(fileId)
    if (local) progress.setMediaOverlayProgress(local.fragment, local.section)
    return local
  }

  function rememberSavedPlace() {
    const place = getSavedPlace()
    if (place) rememberPlace(place)
  }

  // Narration can run ahead into another section while the reader stays put, so the section comes
  // from the narrated sentence rather than the visible one.
  watch(mediaOverlay.currentFragment, (fragment) => {
    if (!isNarratingHere.value || !fragment) return
    if (!mediaOverlay.isDetached.value) relocatedBy = 'narration'
    const section = mediaOverlay.currentSectionIndex.value ?? resolveSectionIndex(fragment) ?? sectionIndex.value
    if (isVisiting) return
    rememberPlace({ section, fragment })
    progress.setMediaOverlayProgress(fragment, section)
  })

  // The reader's progress asks for these to hold a save another device moved back behind, and asks the
  // reader. Once handed off nobody is there to answer, and the voice still playing is the live position,
  // so no time is given and the save goes ahead.
  async function secondsAt(fragment: string, section: number | null): Promise<number | null> {
    const playlist = await loadPlaylist()
    return playlist && !isHandedOff() ? mediaOverlayFragmentSeconds(playlist, fragment, section) : null
  }

  // ---- The page -------------------------------------------------------------------------------------

  let chapterDoc: Document | null = null
  let resumeHighlight: { el: Element; cls: string } | null = null

  function clearResumeHighlight() {
    resumeHighlight?.el.classList.remove(resumeHighlight.cls)
    resumeHighlight = null
  }

  // Shows where playback will pick up. Foliate owns the highlight while narration is active.
  function showResumeHighlight(doc: Document) {
    clearResumeHighlight()
    if (isNarratingHere.value) return
    const id = getSavedPlace()?.fragment.split('#')[1]
    const el = id ? doc.getElementById(id) : null
    if (!el) return
    const cls = getMediaActiveClass() ?? MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS
    el.classList.add(cls)
    resumeHighlight = { el, cls }
  }

  function onChapterLoad(doc: Document) {
    chapterDoc = doc
    if (!getMediaOverlay()) return
    injectMediaOverlayHighlightCss(doc, getMediaActiveClass())
    showResumeHighlight(doc)
    follow.bindRenderer(getRenderer())
    follow.bindChapterDocument(doc)
    scheduleWarmUp()
  }

  watch(isNarratingHere, (active) => {
    if (active) return
    if (chapterDoc) showResumeHighlight(chapterDoc)
    scheduleWarmUp()
  })

  // Ids such as Kobo spans repeat across chapters, so the section is checked too.
  function narratedElementInChapter(): Element | null {
    const fragment = mediaOverlay.currentFragment.value
    const id = fragment?.split('#')[1]
    if (!fragment || !id || !chapterDoc) return null
    if (resolveSectionIndex(fragment) !== sectionIndex.value) return null
    return chapterDoc.getElementById(id)
  }

  // Whether the narrated sentence was in view the last time the reader moved or a new sentence was
  // highlighted. Lets a highlight that scrolls off the bottom of the reader's chosen view pull the
  // view along, while one the reader left behind on purpose stays where it is.
  let wasInView = true

  const follow = useMediaOverlayFollow({
    isNarrating: () => isNarratingHere.value,
    isScrolledFlow: () => getRenderer()?.getAttribute?.('flow') === 'scrolled',
    onScrollIntent: mediaOverlay.detach,
    onRelocate: (visible) => {
      if (mediaOverlay.isDetached.value) wasInView = isNarrationInView(narratedElementInChapter(), visible)
    },
  })

  setMediaOverlayFollow((el) => {
    const decision = decideNarrationFollow(el, getVisibleRange(), {
      detached: mediaOverlay.isDetached.value,
      wasInView,
      scrolling: follow.isScrolling(),
    })
    wasInView = decision.inView
    if (decision.attach) mediaOverlay.attach()
    return decision.follow
  })

  // ---- Speed ----------------------------------------------------------------------------------------

  const audiobookDefaults = useReaderDefaultSettings<AudioReaderSettings>('m4b')
  // Loaded once and shared with the warm-up, so the first press of play does not wait on it.
  let audiobookDefaultsLoad: Promise<void> | null = null
  // Null until the first start of this reader session picks the book's speed.
  let sessionRate: number | null = null

  function loadAudiobookDefaults() {
    audiobookDefaultsLoad ??= audiobookDefaults.load().catch(() => {})
    return audiobookDefaultsLoad
  }

  // A speed the listener picks is remembered for this book only; the session's initial speed is not
  // written back, so books never listened to keep following the default.
  watch(mediaOverlay.rate, (rate) => {
    if (sessionRate === null || rate === sessionRate) return
    if (mediaOverlay.currentBook.value?.bookFileId !== fileId) return
    sessionRate = rate
    bookSettings.updateBookSettings({ narrationSpeed: rate })
  })

  // ---- Starting -------------------------------------------------------------------------------------

  let warmUpTimer: ReturnType<typeof setTimeout> | null = null
  // Not a sliding debounce: while a book loads, relocations keep arriving and would postpone
  // warming until after the reader pressed play.
  function scheduleWarmUp() {
    if (warmUpTimer) return
    warmUpTimer = setTimeout(() => {
      warmUpTimer = null
      void warmUp()
    }, PREPARE_DELAY_MS)
  }

  watch([progress.cfi, progress.fraction], () => {
    if (getMediaOverlay()) scheduleWarmUp()
  })

  async function warmUp() {
    const overlay = getMediaOverlay()
    if (!overlay?.prepare || !isEpub || isNarratingHere.value) return
    await loadPlaylist()
    if (!isAvailable.value || isNarratingHere.value) return
    void loadAudiobookDefaults()
    const saved = await resolveSavedPlace()
    if (isNarratingHere.value) return
    if (saved) {
      await overlay.prepare(saved.section, (item) => item.text === saved.fragment)
      return
    }
    const visible = getVisibleRange()
    await overlay.prepare(sectionIndex.value, visible ? mediaOverlayEntriesOverlapping(visible) : undefined)
  }

  // Starts narration in `section` at the first <par> that `matches` accepts; if none plays, it
  // falls back to the start of the section instead of staying silent.
  async function begin(section: number, matches: ((item: { text: string }) => boolean) | null, isSavedPlace = false) {
    const id = ++startId
    const overlay = getMediaOverlay()
    if (!overlay) {
      toast.error(t('reader.narration.noEmbedded'))
      return
    }
    const book = describeBook()
    if (!book) return

    isVisiting = !isSavedPlace && !isPeek.value && !trackingEnabled.value
    clearResumeHighlight()

    // Picked once per reader session so "Narrate from here" restarts keep the current speed.
    if (sessionRate === null) {
      await loadAudiobookDefaults()
      if (id !== startId) return
      sessionRate = (bookSettings.effective.value as EpubReaderSettings).narrationSpeed ?? audiobookDefaults.effective.value.playbackSpeed
      mediaOverlay.setRate(sessionRate)
    }
    relocatedBy = 'narration'

    await mediaOverlay.start(
      overlay,
      () => startMediaOverlayWithFallback(overlay, section, matches, () => id === startId && mediaOverlay.isActive.value),
      book,
      { narrateFromHere: playFromPage, returnToNarration },
      { trackingEnabled: !isPeek.value && !isVisiting },
    )
  }

  watch(trackingEnabled, (tracked) => {
    if (!tracked || !isVisiting) return
    isVisiting = false
    startId++
    if (isNarratingHere.value) mediaOverlay.stop()
  })

  async function playFromPage() {
    const visible = getVisibleRange()
    await begin(sectionIndex.value, visible ? mediaOverlayEntriesOverlapping(visible) : null)
  }

  async function returnToNarration() {
    const fragment = mediaOverlay.currentFragment.value
    mediaOverlay.attach()
    wasInView = true
    if (fragment) await goTo(fragment)
  }

  async function toggle() {
    clearPage()
    if (isNarratingHere.value) {
      mediaOverlay.toggle()
      return
    }
    const saved = await resolveSavedPlace()
    if (saved) await begin(saved.section, (item) => item.text === saved.fragment, true)
    else await playFromPage()
  }

  async function playFrom(range: Range | null) {
    clearPage()
    await begin(sectionIndex.value, range ? mediaOverlayEntriesOverlapping(range) : null)
  }

  // ---- Leaving the reader and coming back -----------------------------------------------------------

  onUnmounted(
    registerNarrationChapters({
      toc: chapters,
      resolveSectionIndex,
      hasNarration: sectionHasMediaOverlay,
      playSection: (section) => begin(section, null),
    }),
  )

  function whenBookDetailsLoaded(): Promise<void> {
    if (bookMeta.value) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(finish, BOOK_DETAILS_WAIT_MS)
      const stop = watch(bookMeta, (value) => {
        if (value) finish()
      })
      function finish() {
        clearTimeout(timer)
        stop()
        resolve()
      }
    })
  }

  const { resumeHandedOffNarration, isHandedOff } = useReaderNarrationHandoff({
    fileId,
    isPeek,
    isVisiting: () => isVisiting,
    isNarratingHere,
    isMediaOverlayAvailable: isAvailable,
    chapters,
    releaseNarration,
    progress,
    saveNarrationPos: (section, fragment) => rememberPlace({ section, fragment }),
    bookDetailsLoaded: whenBookDetailsLoaded,
    buildTtsBook: async () => describeBook(),
    beginNarration: (section, matches) => begin(section, matches, true),
    adoptRate: (rate) => {
      sessionRate = rate
    },
  })

  onUnmounted(() => {
    startId++
    if (warmUpTimer) clearTimeout(warmUpTimer)
    if (isNarratingHere.value) mediaOverlay.stop()
  })

  const source: ListenSource = {
    isAvailable,
    isRecorded: true,
    isSpeaking: isSpeakingHere,
    holdsPlace: isSpeakingHere,
    prepare,
    toggle,
    playFrom,
    pageTurnedByHand,
    relocationSource: () => relocatedBy,
  }

  return {
    source,
    isAbsent,
    isActive: isNarratingHere,
    isPlaying: isSpeakingHere,
    pause: mediaOverlay.pause,
    resume: mediaOverlay.resume,
    stop: mediaOverlay.stop,
    onChapterLoad,
    pageTurnedByHand,
    resolveSavedPlace,
    rememberSavedPlace,
    secondsAt,
    resumeHandedOffNarration,
  }
}
