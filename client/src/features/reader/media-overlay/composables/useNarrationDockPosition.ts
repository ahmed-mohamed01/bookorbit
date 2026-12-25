import { computed } from 'vue'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'

// The start button can meet a floating audiobook or text-to-speech bar, so it also clears their published heights.
export const NARRATION_ABOVE_FOOTER_CLASS =
  'bottom-[max(3.5rem,var(--now-playing-clearance,0px),var(--tts-mini-player-clearance,0px))] sm:bottom-[max(3.75rem,var(--now-playing-clearance,0px),var(--tts-mini-player-clearance,0px))]'

// Without the reader footer, the bottom page margin still holds the page-number and time-left
// line, so the narration controls sit above it instead of on top of it.
export function useNarrationDockPosition() {
  const { isReaderFooterVisible } = useTtsMiniPlayerUi()
  return computed(() => (isReaderFooterVisible.value ? NARRATION_ABOVE_FOOTER_CLASS : 'bottom-10'))
}
