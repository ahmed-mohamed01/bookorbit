import { inject, nextTick, onMounted, type Ref } from 'vue'
import { matchedRouteKey, onBeforeRouteLeave, routerKey } from 'vue-router'
import { useDiscoverSession } from './discover-session'

export interface DiscoverSelection {
  sectionId: string
  workKey?: string
  fromRow: boolean
}

export interface DiscoverHistoryPosition {
  top: number
  selection: DiscoverSelection | null
}

export function useDiscoverHistory(
  page: Ref<HTMLElement | null>,
  selection: Ref<DiscoverSelection | null>,
  restoreOpener: (opener: HTMLElement | null) => void,
  scroller?: Ref<HTMLElement | null>,
) {
  const router = inject(routerKey, null)
  const matchedRoute = inject(matchedRouteKey, null)
  const session = useDiscoverSession()
  if (!router || !matchedRoute) return
  const entry = router.options.history.state.position

  function shelfElements() {
    return [...(page.value?.querySelectorAll<HTMLElement>('[data-discover-shelf]') ?? [])]
  }

  onBeforeRouteLeave((to) => {
    const positions = session.value?.discoverHistory
    const shell = scroller?.value ?? page.value?.closest<HTMLElement>('.app-shell-scroll')
    if ((to.name !== 'recommendations-award' && to.name !== 'recommendations-header') || !positions || typeof entry !== 'number' || !shell) return
    positions.set(entry, { top: shell.scrollTop, selection: selection.value })
    if (positions.size > 8) positions.delete(positions.keys().next().value!)
  })

  onMounted(async () => {
    const current = session.value
    const shell = scroller?.value ?? page.value?.closest<HTMLElement>('.app-shell-scroll')
    if (!shell) return
    const saved = typeof entry === 'number' ? current?.discoverHistory.get(entry) : undefined
    if (!saved) {
      shell.scrollTo({ top: 0, behavior: 'instant' })
      return
    }
    await nextTick()
    if (current !== session.value || !page.value?.isConnected) return
    if (typeof entry === 'number') current?.discoverHistory.delete(entry)
    shell.scrollTo({ top: saved.top, behavior: 'instant' })
    for (const shelf of shelfElements()) {
      const id = shelf.dataset.discoverShelf!
      const picked = saved.selection
      if (picked?.sectionId !== id) continue
      const trigger = picked.fromRow
        ? shelf.querySelector<HTMLElement>('[data-discover-row]')
        : [...shelf.querySelectorAll<HTMLElement>('[data-discover-work]')].find((element) => element.dataset.discoverWork === picked.workKey)
      if (trigger) {
        restoreOpener(trigger)
        selection.value = picked
      }
    }
  })
}
