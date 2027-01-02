import { watch, type Ref } from 'vue'
import { until } from '@vueuse/core'
import { useAudiobookPlayer } from '@/features/audio-player/composables/useAudiobookPlayer'
import { useMediaOverlay } from '@/features/reader/media-overlay/composables/useMediaOverlay'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'

interface PeekVoicesOptions {
  bookId: number
  fileId: number
  isPeek: Readonly<Ref<boolean>>
  trackingEnabled: Readonly<Ref<boolean>>
}

/**
 * Voices outlive their reader, and a page follows whatever voice reads its book. So a reader opened
 * to read first ends the ones a peek left behind, which would carry its page to the peeked place.
 * Read-along narration is settled where the reader takes it over.
 */
export function usePeekVoices({ bookId, fileId, isPeek, trackingEnabled }: PeekVoicesOptions) {
  const audiobook = useAudiobookPlayer()
  const speech = useTtsPlayer()
  const narration = useMediaOverlay()
  let wasPeek = isPeek.value

  // A peek still loading has no book to show yet.
  const isPeekOfThisBook = () => audiobook.peek.value && (audiobook.session.value?.bookId ?? bookId) === bookId

  function endPeekVoices() {
    const spoken = speech.currentBook.value
    if (spoken?.bookFileId === fileId && spoken.isTracked?.() === false) speech.stopPlayback()
    if (isPeekOfThisBook()) void audiobook.close()
  }

  async function keepAudiobook() {
    const wasLoading = audiobook.status.value === 'loading'
    await until(audiobook.status).not.toBe('loading')
    if (!isPeekOfThisBook()) return
    if (wasLoading || audiobook.wantPlay.value) audiobook.startTracking()
    else void audiobook.close()
  }

  if (!isPeek.value) endPeekVoices()

  // The peek becomes reading: what is playing counts along, and what only waits gives way to the page.
  watch(isPeek, (peek) => {
    if (peek) return
    if (!trackingEnabled.value) wasPeek = false
    else if (isPeekOfThisBook()) void keepAudiobook()
    if (narration.currentBook.value?.bookFileId === fileId) narration.stopBackground({ discard: true })
  })

  // A visit to another passage ends: what was played there is not where the reader had got to.
  watch(trackingEnabled, (tracked) => {
    if (tracked && !wasPeek) endPeekVoices()
    wasPeek = isPeek.value
  })
}
