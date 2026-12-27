import { inject, nextTick, onActivated, onMounted, onUnmounted, watch, type Ref } from 'vue'
import { matchedRouteKey, onBeforeRouteUpdate, routerKey } from 'vue-router'
import { useDiscoverSession } from './discover-session'

const LIST_PAGES = new Set(['recommendations-award', 'recommendations-header'])

export interface DiscoverSelection {
  sectionId: string
  workKey: string
}

export interface DiscoverHistoryPosition {
  top: number
  selection: DiscoverSelection | null
}

const MAX_POSITIONS = 8

export function useDiscoverHistory(
  page: Ref<HTMLElement | null>,
  selection: Ref<DiscoverSelection | null>,
  restoreOpener: (opener: HTMLElement | null) => void,
  scroller?: Ref<HTMLElement | null>,
  ready?: Readonly<Ref<boolean>>,
) {
  const router = inject(routerKey, null)
  const matchedRoute = inject(matchedRouteKey, null)
  const session = useDiscoverSession()
  if (!router || !matchedRoute) return
  // View switches and card links push entries without leaving the page, so the entry is read each time, never once.
  const entry = () => {
    const position = router.options.history.state.position
    return typeof position === 'number' ? position : undefined
  }

  function shell() {
    return scroller?.value ?? page.value?.closest<HTMLElement>('.app-shell-scroll') ?? null
  }

  function shelfElements() {
    return [...(page.value?.querySelectorAll<HTMLElement>('[data-discover-shelf]') ?? [])]
  }

  function save(position: number | string | undefined) {
    const positions = session.value?.discoverHistory
    const element = shell()
    if (!positions || position === undefined || !element) return
    positions.delete(position)
    positions.set(position, { top: element.scrollTop, selection: selection.value })
    if (positions.size > MAX_POSITIONS) positions.delete(positions.keys().next().value!)
  }

  let waiting: number | string | undefined

  async function restore(position: number | string | undefined, fallbackTop: number | null) {
    const current = session.value
    const element = shell()
    if (!element) return
    const saved = position === undefined ? undefined : current?.discoverHistory.get(position)
    if (!saved) {
      if (fallbackTop !== null) element.scrollTop = fallbackTop
      return
    }
    // Twice: a year list or award opened by the same change places its own year after a tick, and the saved place wins.
    await nextTick()
    await nextTick()
    if (current !== session.value || !page.value?.isConnected) return
    if (ready && !ready.value) {
      waiting = position
      return
    }
    waiting = undefined
    if (position !== undefined) current?.discoverHistory.delete(position)
    const route = router?.currentRoute?.value
    if (route?.name === 'recommendations') current?.discoverHistory.delete(route.fullPath)
    element.scrollTop = saved.top
    for (const shelf of shelfElements()) {
      const id = shelf.dataset.discoverShelf!
      const picked = saved.selection
      if (picked?.sectionId !== id) continue
      const trigger = [...shelf.querySelectorAll<HTMLElement>('[data-discover-work]')].find(
        (element) => element.dataset.discoverWork === picked.workKey,
      )
      if (trigger) {
        restoreOpener(trigger)
        selection.value = picked
      }
    }
  }

  // On Back the history already names the entry being opened, so the one shown is tracked here.
  let shown = entry()

  // A global guard: Discover can stay mounted across list pages, and the router then stops calling its leave guard.
  const stopLeave = router.beforeEach((to, from) => {
    if (from.name !== 'recommendations' || !LIST_PAGES.has(String(to.name)) || !page.value?.isConnected) return
    save(shown)
    save(from.fullPath)
  })

  let updating = false
  onBeforeRouteUpdate(() => {
    updating = true
    save(shown)
  })

  const stop = router.afterEach((to, fromRoute, failure) => {
    if (!updating) {
      // Discover can stay on screen while a list page opens and closes, so returning to it is neither a mount nor an update.
      if (!failure && to.name === 'recommendations' && LIST_PAGES.has(String(fromRoute.name)) && page.value?.isConnected) restoreShown(null)
      return
    }
    updating = false
    const from = shown
    const position = entry()
    if (failure) {
      if (from !== undefined) session.value?.discoverHistory.delete(from)
      return
    }
    shown = position
    // A replace keeps the entry: the place saved for it belongs to what was shown before.
    if (position === from) {
      if (position !== undefined) session.value?.discoverHistory.delete(position)
      return
    }
    waiting = undefined
    void restore(position, to.path !== fromRoute.path || to.query?.view !== fromRoute.query?.view ? 0 : null)
  })
  if (ready)
    watch(ready, (value) => {
      if (value && waiting !== undefined) void restore(waiting, null)
    })
  onUnmounted(() => {
    stop()
    stopLeave()
  })

  function restoreShown(fallbackTop: number | null) {
    const position = entry()
    shown = position
    const locations = session.value?.discoverHistory
    const route = router?.currentRoute?.value
    const fallback = route?.name === 'recommendations' && locations?.has(route.fullPath) ? route.fullPath : undefined
    void restore(position !== undefined && locations?.has(position) ? position : fallback, fallbackTop)
  }

  onMounted(() => restoreShown(0))
  // The layout keeps Discover alive, so coming Back from a list page reactivates it instead of mounting it.
  onActivated(() => restoreShown(null))
}
