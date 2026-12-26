import { computed, effectScope, ref, watch, type ComputedRef } from 'vue'
import { useMediaOverlay } from '@/features/reader/media-overlay/composables/useMediaOverlay'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import { useAudiobookPlayer } from './useAudiobookPlayer'

type NowPlayingOwner = 'audiobook' | 'tts' | 'read-along'

const FALLBACK_ORDER: NowPlayingOwner[] = ['audiobook', 'tts', 'read-along']

let owner: ComputedRef<NowPlayingOwner | null> | null = null

function createOwner(): ComputedRef<NowPlayingOwner | null> {
  const player = useAudiobookPlayer()
  const tts = useTtsPlayer()
  const narration = useMediaOverlay()
  const lastPlayed = ref<NowPlayingOwner | null>(null)

  const active: Record<NowPlayingOwner, () => boolean> = {
    audiobook: () => player.session.value !== null && player.status.value !== 'idle',
    tts: () => tts.playbackState.value !== 'idle',
    'read-along': () => narration.isActive.value,
  }
  const playing: Record<NowPlayingOwner, () => boolean | string> = {
    audiobook: () => player.isPlaying.value,
    // Speech that is still being generated already counts, so its bar is up while it loads. The state itself
    // is returned so that it counts again when the sound starts.
    tts: () => (tts.playbackState.value === 'loading' || tts.playbackState.value === 'playing') && tts.playbackState.value,
    'read-along': () => narration.isPlaying.value,
  }

  for (const candidate of FALLBACK_ORDER) {
    // Synchronous, so of two players that change in one tick the later one wins.
    watch(
      playing[candidate],
      (isPlaying) => {
        if (isPlaying) lastPlayed.value = candidate
      },
      { immediate: true, flush: 'sync' },
    )
  }

  return computed(() => {
    if (lastPlayed.value && active[lastPlayed.value]()) return lastPlayed.value
    return FALLBACK_ORDER.find((candidate) => active[candidate]()) ?? null
  })
}

/**
 * The one player whose bar is shown: the one that played last, so pausing keeps its bar. When it ends,
 * or nothing has played yet, the first active one in upstream's order. Lives outside any component, so
 * what played last survives page changes.
 */
export function useNowPlayingOwner() {
  owner ??= effectScope(true).run(createOwner)!
  return { owner }
}
