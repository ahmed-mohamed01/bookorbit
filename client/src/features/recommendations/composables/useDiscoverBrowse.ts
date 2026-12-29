import type {
  DiscoverAwardId,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverBrowseSort,
  DiscoverBrowseSource,
  DiscoverItem,
} from '@bookorbit/types'
import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { useRouter, type LocationQueryRaw } from 'vue-router'
import { fetchDiscoverBrowse, fetchDiscoverSettings, saveDiscoverSettings } from '../api/discover'
import { refreshVisibleAnswer } from '../lib/discover-books'
import { listFilter } from '../lib/discover-rows'
import type { DiscoverSession } from './discover-session'
import { useDiscoverRoute } from './useDiscoverRoute'

export const SEARCH_DELAY_MS = 300
const SEARCH_MAX_LENGTH = 300
const MAX_LIBRARY_ID = 2_147_483_647

export function positiveInteger(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined
  const number = Number(value)
  return number > 0 && number <= max ? number : undefined
}

function toggle<T>(values: T[], value: T) {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value]
}

export function normalizeQuery(value: string) {
  return value.trim().slice(0, SEARCH_MAX_LENGTH)
}

function settingsKey({ sourcesOff, awardsOff, pageSize, libraryId }: DiscoverBrowseSettings) {
  return JSON.stringify([[...sourcesOff].sort(), [...awardsOff].sort(), pageSize, libraryId])
}

type BrowseVisit = { routeKey: string; response: DiscoverBrowseResponse }
const lastVisit = new WeakMap<object, BrowseVisit>()
const annotationStamps = new WeakMap<DiscoverItem, number>()

export function useDiscoverBrowse(account?: Ref<Pick<DiscoverSession, 'formatStamp'> | null>, feedOnly = false) {
  const route = useDiscoverRoute()
  const router = useRouter()
  const canBrowse = computed(
    () => route.active && (!feedOnly || (route.name !== 'recommendations-header' && !(typeof route.query.card === 'string' && route.query.card))),
  )
  const page = computed(
    () => positiveInteger(!feedOnly || (route.name === 'recommendations' && route.query.view === 'lists') ? route.query.page : undefined) ?? 1,
  )
  const sort = computed<DiscoverBrowseSort>(() => {
    const value = route.query.sort
    return value === 'oldest' || value === 'source' ? value : 'newest'
  })
  // For you, and the web and book club lists, are not part of the headers this narrows.
  const narrowed = computed(() => {
    if (!feedOnly || route.name !== 'recommendations' || route.query.view !== 'lists') return {}
    const { group, award } = listFilter(route.query)
    if (group === 'awards') return { group, award: award ?? undefined }
    return group === 'readers' || group === 'critics' ? { group } : {}
  })
  const narrowedKey = computed(() => JSON.stringify(narrowed.value))
  const routeQuery = computed(() =>
    (!feedOnly || (route.name === 'recommendations' && route.query.view === 'lists')) && typeof route.query.q === 'string'
      ? normalizeQuery(route.query.q)
      : '',
  )
  const library = computed(() => positiveInteger(route.query.library, MAX_LIBRARY_ID))
  const q = ref(routeQuery.value)
  const browseKey = (currentPage: number) => JSON.stringify([currentPage, sort.value, routeQuery.value, library.value, narrowedKey.value])
  const saved = account?.value ? lastVisit.get(account.value) : undefined
  const cached = saved?.routeKey === browseKey(page.value) ? saved.response : null
  let shownRouteKey = cached ? saved?.routeKey : undefined
  const response = shallowRef<DiscoverBrowseResponse | null>(cached)
  const shownKey = ref(cached ? JSON.stringify([shownRouteKey, settingsKey(cached.settings)]) : undefined)
  const shownQuery = ref(cached ? routeQuery.value : '')
  const shownNarrowing = ref(cached ? narrowedKey.value : '')
  const settings = shallowRef<DiscoverBrowseSettings | null>(cached?.settings ?? null)
  const reload = ref(0)
  let replaceOnRefresh = false
  const fetching = ref(false)
  const pendingSaves = ref(0)
  const saving = computed(() => pendingSaves.value > 0)
  const loading = computed(() => fetching.value || saving.value)
  const fetchError = ref(false)
  const saveError = ref(false)
  const error = computed(() => fetchError.value || saveError.value)
  let saveQueue = Promise.resolve()
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let pageCorrection: { from: number; to: number } | undefined
  let disposed = false

  function replaceQuery(query: LocationQueryRaw) {
    if (!route.active || router.currentRoute.value.path !== route.path) return
    return router.replace({ path: route.path, hash: route.hash, query: { ...route.query, ...query } })
  }

  function setPage(value: number) {
    if (fetchError.value && page.value === value) reload.value += 1
    return replaceQuery({ page: value > 1 ? String(value) : undefined })
  }

  function setQuery(value: string) {
    q.value = value
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = undefined
      const query = normalizeQuery(q.value)
      if (query === routeQuery.value) return
      void replaceQuery({ page: undefined, q: query || undefined })
    }, SEARCH_DELAY_MS)
  }

  function showsCurrentSelection(displayed: DiscoverBrowseResponse) {
    return shownRouteKey === browseKey(page.value) && settings.value !== null && settingsKey(settings.value) === settingsKey(displayed.settings)
  }

  function refresh() {
    if (canBrowse.value && (!response.value || showsCurrentSelection(response.value))) reload.value += 1
  }

  function reloadAfterUnhide() {
    if (!canBrowse.value) return
    replaceOnRefresh = true
    reload.value += 1
  }

  function updateSettings(update: (current: DiscoverBrowseSettings) => Partial<DiscoverBrowseSettings>) {
    pendingSaves.value += 1
    const owner = account?.value
    const obsolete = () => disposed || (account && (!owner || account.value !== owner))
    const result = saveQueue
      .then(async () => {
        if (obsolete()) return false
        const current = await fetchDiscoverSettings()
        if (obsolete()) return false
        const changes = update(current)
        const saved = await saveDiscoverSettings({ ...current, ...changes })
        if (obsolete()) return false
        settings.value = saved
        saveError.value = false
        const query: LocationQueryRaw = { page: undefined }
        if (changes.libraryId !== undefined) query.library = saved.libraryId === null ? undefined : String(saved.libraryId)
        await replaceQuery(query)
        return true
      })
      .catch(() => {
        if (!obsolete()) saveError.value = true
        return false
      })
      .finally(() => {
        pendingSaves.value -= 1
      })
    saveQueue = result.then(() => undefined)
    return result
  }

  function toggleSource(source: DiscoverBrowseSource) {
    return updateSettings((current) => ({ sourcesOff: toggle(current.sourcesOff, source) }))
  }

  function toggleAward(id: DiscoverAwardId) {
    return updateSettings((current) => {
      if (!current.sourcesOff.includes('awards')) return { awardsOff: toggle(current.awardsOff, id) }
      return {
        sourcesOff: current.sourcesOff.filter((source) => source !== 'awards'),
        awardsOff: (response.value?.offered.awards ?? []).filter((award) => award !== id),
      }
    })
  }

  function setLibrary(libraryId: number | null) {
    return updateSettings(() => ({ libraryId }))
  }

  function showAllSources() {
    return updateSettings(() => ({ sourcesOff: [], awardsOff: [] }))
  }

  if (account) {
    watch(
      account,
      () => {
        response.value = null
        settings.value = null
        shownRouteKey = undefined
        shownKey.value = undefined
        shownQuery.value = ''
        shownNarrowing.value = ''
        saveError.value = false
        fetchError.value = false
      },
      { flush: 'sync' },
    )
  }

  watch(routeQuery, (value) => {
    if (searchTimer === undefined && value !== normalizeQuery(q.value)) q.value = value
  })

  watch(
    canBrowse,
    (enabled) => {
      if (enabled) refresh()
      else if (searchTimer !== undefined) {
        clearTimeout(searchTimer)
        searchTimer = undefined
        q.value = routeQuery.value
      }
    },
    { flush: 'sync' },
  )

  watch(
    [page, sort, routeQuery, library, saving, reload, () => account?.value, canBrowse, narrowedKey],
    async (
      [page, sort, q, library, saving, reload, owner, enabled, narrowing],
      [previousPage, previousSort, previousQuery, previousLibrary, wasSaving, previousReload, previousOwner, , previousNarrowing],
      onCleanup,
    ) => {
      if (!enabled || saving || (account && !owner)) {
        fetching.value = false
        return
      }
      if (
        pageCorrection?.from === previousPage &&
        pageCorrection?.to === page &&
        sort === previousSort &&
        q === previousQuery &&
        library === previousLibrary &&
        reload === previousReload &&
        owner === previousOwner &&
        narrowing === previousNarrowing &&
        !wasSaving
      ) {
        fetching.value = false
        return
      }
      let current = true
      onCleanup(() => {
        current = false
      })

      const displayed = response.value
      const quiet = displayed !== null && showsCurrentSelection(displayed) && (!wasSaving || saveError.value)
      const stamp = owner?.formatStamp ?? 0
      fetching.value = true
      fetchError.value = false
      try {
        const answer = await fetchDiscoverBrowse({ page, sort, q, library, fullPersonal: feedOnly, byYear: feedOnly, ...narrowed.value })
        if (!current) return
        const routeKey = browseKey(answer.page)
        const key = JSON.stringify([routeKey, settingsKey(answer.settings)])
        // A new build is a new set of rows. Only the same build is merged, so its rows keep their place.
        const sameBuild = displayed?.generatedAt === answer.generatedAt && !!displayed?.everyone === !!answer.everyone
        const next = quiet && sameBuild && !replaceOnRefresh && key === shownKey.value ? refreshVisibleAnswer(displayed, answer) : answer
        replaceOnRefresh = false
        // Items carried forward without fresh annotations keep their previous stamp.
        for (const { items } of [
          ...answer.pinned,
          ...answer.headers,
          ...next.pinned,
          ...next.headers,
          ...(answer.everyone ? [answer.everyone] : []),
        ]) {
          for (const item of items) {
            if (!annotationStamps.has(item)) annotationStamps.set(item, stamp)
          }
        }
        if (owner) lastVisit.set(owner, { routeKey, response: answer })
        shownRouteKey = routeKey
        shownKey.value = key
        shownQuery.value = q
        shownNarrowing.value = narrowing
        response.value = next
        settings.value = answer.settings
        saveError.value = false
        if (answer.page !== page) {
          const correction = { from: page, to: answer.page }
          pageCorrection = correction
          try {
            await setPage(answer.page)
          } finally {
            if (pageCorrection === correction) pageCorrection = undefined
          }
        }
      } catch {
        if (current && !quiet) fetchError.value = true
      } finally {
        if (current) fetching.value = false
      }
    },
    { immediate: true },
  )

  watch(
    [() => route.active, canBrowse, () => account?.value],
    async ([active, enabled, owner], _, onCleanup) => {
      if (!active || enabled || settings.value || (account && !owner)) return
      let current = true
      onCleanup(() => {
        current = false
      })
      try {
        const answer = await fetchDiscoverSettings()
        if (current && !settings.value && !saving.value) settings.value = answer
      } catch {
        // The list can still open when its toolbar settings fail to load.
      }
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    disposed = true
    clearTimeout(searchTimer)
  })

  function annotationStamp(book: DiscoverItem) {
    return annotationStamps.get(book) ?? 0
  }

  return {
    response,
    canBrowse,
    shownKey,
    catalogueReady: computed(
      () =>
        !!response.value &&
        (showsCurrentSelection(response.value) ||
          (!fetching.value &&
            response.value.page === page.value &&
            shownQuery.value === routeQuery.value &&
            shownNarrowing.value === narrowedKey.value)),
    ),
    page,
    library,
    q,
    settings,
    loading,
    error,
    fetchError,
    annotationStamp,
    refresh,
    reloadAfterUnhide,
    setPage,
    setQuery,
    toggleSource,
    toggleAward,
    setLibrary,
    showAllSources,
  }
}
