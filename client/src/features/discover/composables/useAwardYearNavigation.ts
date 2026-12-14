import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import type { DiscoverAwardId, DiscoverAwardYearSummary } from '@bookorbit/types'
import { awardHeadingYear, awardIndexAt } from '../lib/discover-awards'

const SCROLL_SETTLE_MS = 150

export function useAwardYearNavigation(
  scroller: Ref<HTMLElement | undefined>,
  list: Ref<HTMLElement | null>,
  strip: Ref<HTMLElement | null>,
  id: Ref<DiscoverAwardId | null>,
  years: Ref<DiscoverAwardYearSummary[]>,
  query: Ref<unknown>,
  winnersOnly: Ref<boolean>,
  load: (years: DiscoverAwardYearSummary[], first: number, last: number) => void,
) {
  const active = ref<number>()
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function range() {
    const shell = scroller.value
    const sections = list.value?.children
    if (!shell || !sections?.length || sections.length !== years.value.length) return
    const { top, bottom } = shell.getBoundingClientRect()
    const edge = Math.min(bottom, Math.max(top, strip.value?.getBoundingClientRect().bottom ?? top))
    const topAt = (index: number) => sections[index]!.getBoundingClientRect().top
    const first = awardIndexAt(sections.length, topAt, edge + 1)
    const last = awardIndexAt(sections.length, topAt, Math.max(edge + 1, bottom - 1))
    active.value = years.value[first]?.year
    return { first, last }
  }

  function loadVisible() {
    if (timer !== undefined) return
    const indices = range()
    if (indices) load(years.value, indices.first, indices.last)
  }

  function schedule() {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        range()
      })
    }
    clearTimeout(timer)
    // Smooth scrolling, scrollbar drags and flings can cross many years before coming to rest.
    timer = setTimeout(() => {
      timer = undefined
      loadVisible()
    }, SCROLL_SETTLE_MS)
  }

  function jump(year: number | undefined, focus = false) {
    const shell = scroller.value
    if (!shell) return
    const index = years.value.findIndex((entry) => entry.year === year)
    const target = list.value?.children[index]
    const top = target
      ? shell.scrollTop + target.getBoundingClientRect().top - shell.getBoundingClientRect().top - (strip.value?.offsetHeight ?? 0)
      : 0
    shell.scrollTo({ top, behavior: 'instant' })
    if (focus) target?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    schedule()
  }

  function followActiveYear(year: number | undefined) {
    const bar = strip.value
    const current = bar?.querySelector<HTMLElement>(`[data-jump-year="${year}"]`)
    if (!bar || !current) return
    const viewport = bar.getBoundingClientRect()
    const item = current.getBoundingClientRect()
    const left = Math.min(0, item.left - viewport.left) || Math.max(0, item.right - viewport.right)
    if (left) bar.scrollBy({ left, behavior: 'instant' })
  }

  watch(active, followActiveYear, { flush: 'post' })
  watch(
    [scroller, id, years, query, winnersOnly],
    ([shell, awardId, summaries, target, onlyWinners], [previousShell, previousId, previousYears, previousQuery, previouslyOnlyWinners]) => {
      if (!shell || !summaries.length) {
        active.value = undefined
        return
      }
      const newLocation = shell !== previousShell || awardId !== previousId || !previousYears?.length || target !== previousQuery
      const sameLayout =
        summaries.length === previousYears?.length &&
        summaries.every(({ year, winners, nominees }, index) => {
          const previous = previousYears[index]
          return year === previous?.year && winners === previous.winners && nominees === previous.nominees
        })
      if (!newLocation && sameLayout && onlyWinners === previouslyOnlyWinners) return
      jump(awardHeadingYear(summaries, newLocation ? target : shell.scrollTop > 0 ? String(active.value) : undefined))
    },
    { flush: 'post' },
  )
  useEventListener(scroller, 'scroll', schedule, { passive: true })
  useResizeObserver(scroller, schedule)
  onScopeDispose(() => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
  })

  return { active, jump, loadVisible }
}
