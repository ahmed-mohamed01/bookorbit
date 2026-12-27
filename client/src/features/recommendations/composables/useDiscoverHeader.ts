import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useRouter, type LocationQueryRaw } from 'vue-router'
import type { DiscoverHeaderPage, DiscoverItem } from '@bookorbit/types'
import { fetchDiscoverHeader } from '../api/discover'
import type { useDiscoverSession } from './discover-session'
import { normalizeQuery, positiveInteger, SEARCH_DELAY_MS } from './useDiscoverBrowse'
import { useDiscoverRoute } from './useDiscoverRoute'

export function useDiscoverHeader(session: ReturnType<typeof useDiscoverSession>) {
  const route = useDiscoverRoute()
  const router = useRouter()
  const id = computed(() =>
    route.name === 'recommendations-header' &&
    typeof route.params.id === 'string' &&
    route.params.id !== 'saved' &&
    !route.params.id.startsWith('latest:')
      ? route.params.id
      : '',
  )
  const page = computed(() => positiveInteger(route.query.page) ?? 1)
  const routeQuery = computed(() => (typeof route.query.q === 'string' ? normalizeQuery(route.query.q) : ''))
  const q = ref(routeQuery.value)
  const shownQuery = ref('')
  const response = shallowRef<DiscoverHeaderPage | null>(null)
  const state = ref<'idle' | 'loading' | 'ready' | 'not-found' | 'error'>('idle')
  const reload = ref(0)
  let annotationStamp = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let correction: { id: string; page: number; q: string } | undefined

  function replaceQuery(query: LocationQueryRaw, replace = true) {
    if (!route.active || router.currentRoute.value.path !== route.path) return
    const location = { path: route.path, hash: route.hash, query: { ...route.query, ...query } }
    return replace ? router.replace(location) : router.push(location)
  }

  function setPage(value: number) {
    if (value === page.value) {
      if (state.value === 'error') refresh()
      return
    }
    void replaceQuery({ page: value > 1 ? String(value) : undefined }, false)
  }

  function setQuery(value: string) {
    q.value = value
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      const normalized = normalizeQuery(value)
      if (normalized !== routeQuery.value) void replaceQuery({ page: undefined, q: normalized || undefined })
    }, SEARCH_DELAY_MS)
  }

  function refresh() {
    reload.value += 1
  }

  watch([id, routeQuery, () => route.active], ([, value]) => {
    clearTimeout(searchTimer)
    q.value = value
  })

  watch(
    [id, page, routeQuery, session, reload, () => route.active],
    async ([id, page, q, owner, , active], [previousId, , , previousOwner], onCleanup) => {
      if (id !== previousId || owner !== previousOwner) response.value = null
      if (!active) return
      if (!id || !owner) {
        state.value = 'idle'
        return
      }
      if (id === correction?.id && page === correction.page && q === correction.q && owner === previousOwner) return

      let current = true
      onCleanup(() => {
        current = false
      })
      state.value = 'loading'
      const stamp = owner.formatStamp
      try {
        const answer = await fetchDiscoverHeader(id, { page, q })
        if (!current) return
        annotationStamp = stamp
        shownQuery.value = q
        response.value = answer
        state.value = answer ? 'ready' : 'not-found'
        if (answer && answer.page !== page) {
          const target = { id, page: answer.page, q }
          correction = target
          try {
            await replaceQuery({ page: answer.page > 1 ? String(answer.page) : undefined })
          } finally {
            if (correction === target) correction = undefined
          }
        }
      } catch {
        if (current) state.value = 'error'
      }
    },
    { immediate: true },
  )

  onScopeDispose(() => clearTimeout(searchTimer))

  function latestBook(book: DiscoverItem): DiscoverItem {
    const local = session.value?.formats.get(book.workKey)
    if (!local || local.stamp <= annotationStamp) return book
    return {
      ...book,
      ebook: { ...local.formats.ebook, ownedBookId: book.ebook.ownedBookId },
      audiobook: { ...local.formats.audiobook, ownedBookId: book.audiobook.ownedBookId },
    }
  }

  return { response, q, shownQuery, state, setPage, setQuery, refresh, latestBook }
}
