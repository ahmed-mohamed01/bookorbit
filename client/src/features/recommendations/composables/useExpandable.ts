import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'

function scrollerOf(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement
  while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement
  return parent
}

/**
 * A card that opens in place. Texts marked `data-clamp` inside the element with `ref="card"` are cut short while it is
 * closed; `cut` says whether any of them really is, at the width it has now, so More never shows for nothing.
 */
export function useExpandable(cardRef = 'card') {
  const card = useTemplateRef<HTMLElement>(cardRef)
  const open = shallowRef(false)
  const cut = shallowRef(false)
  let observer: ResizeObserver | undefined

  function measure() {
    // Open, nothing is cut: what was true when it closed still says whether Less is needed.
    if (open.value || !card.value) return
    cut.value = [...card.value.querySelectorAll<HTMLElement>('[data-clamp]')].some((text) => text.scrollHeight - text.clientHeight > 1)
  }

  onMounted(() => {
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // Runs before the frame is drawn, also when a hidden tab is shown, so More is never late.
    observer = new ResizeObserver(measure)
    watch(
      card,
      (element) => {
        observer?.disconnect()
        if (element) observer?.observe(element)
      },
      { immediate: true, flush: 'post' },
    )
  })
  onBeforeUnmount(() => observer?.disconnect())

  async function toggle() {
    open.value = !open.value
    if (open.value) return
    await nextTick()
    measure()
    // A long card closed from its foot would leave the reader further down the page: bring its top back.
    const element = card.value
    const scroller = element && scrollerOf(element)
    if (scroller && element.getBoundingClientRect().top < scroller.getBoundingClientRect().top) element.scrollIntoView({ block: 'start' })
  }

  return { open, cut: computed(() => cut.value), toggle, measure }
}
