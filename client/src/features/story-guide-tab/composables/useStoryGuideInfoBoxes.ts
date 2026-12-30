import { inject, onBeforeUnmount, provide, type InjectionKey } from 'vue'

const OPEN_BOXES: InjectionKey<Set<symbol>> = Symbol('story-guide-info-boxes')

/** Tells a dialog whether an info box is open above it. The box sits outside the dialog, so it handles Escape and Tab itself. */
export function provideStoryGuideInfoBoxes(): () => boolean {
  const open = new Set<symbol>()
  provide(OPEN_BOXES, open)
  return () => open.size > 0
}

export function useStoryGuideInfoBox(): (open: boolean) => void {
  const boxes = inject(OPEN_BOXES, null)
  const box = Symbol()
  onBeforeUnmount(() => boxes?.delete(box))
  return (open) => {
    if (open) boxes?.add(box)
    else boxes?.delete(box)
  }
}
