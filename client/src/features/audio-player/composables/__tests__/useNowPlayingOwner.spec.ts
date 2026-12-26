import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'

vi.mock('../useAudiobookPlayer', async () => {
  const { ref } = await import('vue')
  const player = { session: ref<object | null>(null), status: ref('idle'), isPlaying: ref(false) }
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

interface Players {
  audiobook: { session: Ref<object | null>; status: Ref<string>; isPlaying: Ref<boolean> }
  tts: { playbackState: Ref<string> }
  narration: { isActive: Ref<boolean>; isPlaying: Ref<boolean> }
}

describe('useNowPlayingOwner', () => {
  let players: Players
  let load: () => Promise<Ref<string | null>>

  beforeEach(async () => {
    vi.resetModules()
    players = {
      audiobook: (await import('../useAudiobookPlayer')).useAudiobookPlayer(),
      tts: (await import('@/features/tts/composables/useTtsPlayer')).useTtsPlayer(),
      narration: (await import('@/features/reader/media-overlay/composables/useMediaOverlay')).useMediaOverlay(),
    } as unknown as Players
    load = async () => (await import('../useNowPlayingOwner')).useNowPlayingOwner().owner
  })

  function openAudiobook() {
    players.audiobook.session.value = {}
    players.audiobook.status.value = 'ready'
  }

  function closeAudiobook() {
    players.audiobook.isPlaying.value = false
    players.audiobook.session.value = null
    players.audiobook.status.value = 'idle'
  }

  function playNarration() {
    players.audiobook.isPlaying.value = false
    players.narration.isActive.value = true
    players.narration.isPlaying.value = true
  }

  it('has no owner while nothing is active', async () => {
    expect((await load()).value).toBeNull()
  })

  it("uses upstream's order for sessions restored after a reload, before anything plays", async () => {
    const owner = await load()
    players.narration.isActive.value = true
    expect(owner.value).toBe('read-along')
    players.tts.playbackState.value = 'paused'
    expect(owner.value).toBe('tts')
    openAudiobook()
    expect(owner.value).toBe('audiobook')
  })

  it('gives the bar to whichever played last, and keeps it there on pause', async () => {
    const owner = await load()
    openAudiobook()
    players.audiobook.isPlaying.value = true
    playNarration()
    expect(owner.value).toBe('read-along')

    players.narration.isPlaying.value = false
    expect(owner.value).toBe('read-along')

    players.tts.playbackState.value = 'loading'
    expect(owner.value).toBe('tts')
    players.tts.playbackState.value = 'paused'
    expect(owner.value).toBe('tts')

    players.audiobook.isPlaying.value = true
    expect(owner.value).toBe('audiobook')
  })

  it('gives the bar back to speech that starts sounding after narration played during its load', async () => {
    const owner = await load()
    players.tts.playbackState.value = 'loading'
    playNarration()
    expect(owner.value).toBe('read-along')

    players.narration.isPlaying.value = false
    players.tts.playbackState.value = 'playing'
    expect(owner.value).toBe('tts')
  })

  it("falls back to upstream's order among the rest when the owner stops", async () => {
    const owner = await load()
    openAudiobook()
    players.tts.playbackState.value = 'paused'
    playNarration()
    expect(owner.value).toBe('read-along')

    players.narration.isPlaying.value = false
    players.narration.isActive.value = false
    expect(owner.value).toBe('audiobook')
    closeAudiobook()
    expect(owner.value).toBe('tts')
    players.tts.playbackState.value = 'idle'
    expect(owner.value).toBeNull()
  })
})
