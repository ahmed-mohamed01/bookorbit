import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, ref } from 'vue'

const audiobook = vi.hoisted(() => ({ current: null as unknown }))
const speech = vi.hoisted(() => ({ currentBook: { value: null as unknown }, stopPlayback: vi.fn<() => void>() }))
const narration = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/features/audio-player/composables/useAudiobookPlayer', () => ({ useAudiobookPlayer: () => audiobook.current }))
vi.mock('@/features/tts/composables/useTtsPlayer', () => ({
  useTtsPlayer: () => speech,
}))
vi.mock('@/features/reader/media-overlay/composables/useMediaOverlay', () => ({ useMediaOverlay: () => narration.current }))

import { usePeekVoices } from '../usePeekVoices'

const makePlayer = (peek: boolean, bookId: number | null, wantPlay = true) => ({
  peek: ref(peek),
  status: ref(bookId === null ? 'loading' : 'ready'),
  wantPlay: ref(wantPlay),
  session: ref(bookId === null ? null : { bookId }),
  close: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  startTracking: vi.fn<() => void>(),
})

function openReader(player: ReturnType<typeof makePlayer>, peek = false) {
  audiobook.current = player
  const isPeek = ref(peek)
  const isVisiting = ref(false)
  const trackingEnabled = computed(() => !isPeek.value && !isVisiting.value)
  effectScope().run(() => usePeekVoices({ bookId: 5, fileId: 9, isPeek, trackingEnabled }))
  return { isPeek, isVisiting }
}

describe('usePeekVoices', () => {
  const stopBackground = vi.fn<() => void>()
  beforeEach(() => {
    stopBackground.mockClear()
    speech.stopPlayback.mockClear()
    speech.currentBook.value = null
    narration.current = { currentBook: ref(null), stopBackground }
  })

  it.each([
    ['ends a peek of this book', true, 5, 1],
    ['ends a peek still loading', true, null, 1],
    ['leaves a peek of another book', true, 6, 0],
    ['leaves real listening', false, 5, 0],
  ])('when the book is opened to read: %s', (_name, peek, bookId, closes) => {
    const player = makePlayer(peek, bookId)
    openReader(player)
    expect(player.close).toHaveBeenCalledTimes(closes)
  })

  it('leaves the voice alone when the reader is a peek itself', () => {
    const player = makePlayer(true, 5)
    openReader(player, true)
    expect(player.close).not.toHaveBeenCalled()
  })

  it('has a speaking voice count once the peek becomes reading, and drops a waiting one', async () => {
    const speaking = makePlayer(true, 5)
    const first = openReader(speaking, true)
    first.isPeek.value = false
    await flushPromises()
    expect(speaking.startTracking).toHaveBeenCalledOnce()
    expect(speaking.close).not.toHaveBeenCalled()

    const waiting = makePlayer(true, 5, false)
    const second = openReader(waiting, true)
    second.isPeek.value = false
    await flushPromises()
    expect(waiting.startTracking).not.toHaveBeenCalled()
    expect(waiting.close).toHaveBeenCalledOnce()
  })

  it('has the voice count when it was still loading as the peek became reading', async () => {
    const loading = makePlayer(true, null, false)
    const reader = openReader(loading, true)
    reader.isPeek.value = false
    await flushPromises()
    expect(loading.startTracking).not.toHaveBeenCalled()
    loading.session.value = { bookId: 5 }
    loading.status.value = 'ready'
    await flushPromises()
    await flushPromises()
    expect(loading.startTracking).toHaveBeenCalledOnce()
    expect(loading.close).not.toHaveBeenCalled()
  })

  it.each([false, true])('ends what was played on a visit once the visit ends, peek turned into reading meanwhile: %s', async (wasPeek) => {
    const player = makePlayer(false, 5)
    narration.current = { currentBook: ref({ bookFileId: 9 }), stopBackground }
    const reader = openReader(player, wasPeek)
    reader.isVisiting.value = true
    await flushPromises()
    reader.isPeek.value = false
    await flushPromises()
    stopBackground.mockClear()
    player.peek.value = true
    speech.currentBook.value = { bookFileId: 9, isTracked: () => false }

    reader.isVisiting.value = false
    await flushPromises()
    expect(player.close).toHaveBeenCalledOnce()
    expect(player.startTracking).not.toHaveBeenCalled()
    expect(speech.stopPlayback).toHaveBeenCalledOnce()
    expect(stopBackground).not.toHaveBeenCalled()
  })
})
