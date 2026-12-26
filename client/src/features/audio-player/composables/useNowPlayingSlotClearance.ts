import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { setNowPlayingClearance } from './useNowPlayingSlot'

/** Keeps the published clearance right for whichever bar the slot holds: only the audiobook bar measures itself. */
export function useNowPlayingSlotClearance(slot: Readonly<Ref<HTMLElement | null>>) {
  let observer: ResizeObserver | null = null

  onMounted(() => {
    if (!slot.value || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(() => setNowPlayingClearance(slot.value))
    observer.observe(slot.value)
  })
  onBeforeUnmount(() => observer?.disconnect())
}
