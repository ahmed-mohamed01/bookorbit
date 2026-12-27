import { computed, ref, watch, type Ref } from 'vue'
import type { DiscoverAwardId, DiscoverAwardYearSummary, DiscoverItem } from '@bookorbit/types'
import { fetchDiscoverAwards, fetchDiscoverAwardYears } from '../api/discover'
import { awardWindows, isDiscoverAwardId } from '../lib/discover-awards'
import { sharedFormats } from '../lib/discover-books'
import { awardYearKey } from './discover-award-cache'
import { isDismissed } from './useDiscoverDismissals'
import { currentBook, isCurrentSession, rememberFormats, useDiscoverSession, type DiscoverSession } from './discover-session'

const MAX_ACTIVE_WINDOWS = 2
const empty: DiscoverItem[] = []

export function loadAwardCatalog(current: DiscoverSession): Promise<void> {
  const cache = current.awards
  if (cache.catalogFlight) return cache.catalogFlight
  cache.catalogFlight = fetchDiscoverAwards()
    .then(({ awards }) => {
      if (!isCurrentSession(current)) return
      const catalog = awards.filter(({ id, years }) => isDiscoverAwardId(id) && years.length > 0)
      const allowed = new Set(catalog.flatMap(({ id, years }) => years.map(({ year }) => awardYearKey(id, year))))
      for (const key of cache.years.keys()) {
        // Leave in-flight markers until their request settles.
        if (!allowed.has(key) && !cache.years.get(key)?.pending) cache.years.delete(key)
      }
      cache.catalog.value = catalog
    })
    .finally(() => {
      cache.catalogFlight = null
    })
  return cache.catalogFlight
}

async function loadWindow(current: DiscoverSession, id: DiscoverAwardId, window: readonly number[]) {
  const from = window[0]
  if (from === undefined) return
  const cache = current.awards
  const stamp = ++current.formatStamp
  cache.activeWindows.set(id, (cache.activeWindows.get(id) ?? 0) + 1)
  for (const year of window) {
    const key = awardYearKey(id, year)
    cache.years.set(key, { ...cache.years.get(key), pending: true, visit: cache.visit })
  }

  try {
    const { years } = await fetchDiscoverAwardYears(id, from, window.length)
    if (!isCurrentSession(current)) return
    const allowed = new Set(cache.catalog.value?.find((award) => award.id === id)?.years.map(({ year }) => year))
    const returned = years.filter(({ year }) => allowed.has(year) && window.includes(year))
    const byYear = new Map(returned.map(({ year, items }) => [year, items]))
    for (const [workKey, formats] of sharedFormats(returned)) rememberFormats(current, workKey, formats, stamp)
    for (const year of window) {
      const key = awardYearKey(id, year)
      if (!allowed.has(year)) {
        cache.years.delete(key)
        continue
      }
      const books = byYear.get(year)
      cache.years.set(key, { books, failedWindow: books ? undefined : window, visit: cache.visit })
    }
  } catch {
    if (!isCurrentSession(current)) return
    for (const year of window) {
      const key = awardYearKey(id, year)
      cache.years.set(key, { books: cache.years.get(key)?.books, failedWindow: window, visit: cache.visit })
    }
  } finally {
    cache.activeWindows.set(id, (cache.activeWindows.get(id) ?? 1) - 1)
  }
}

export function useDiscoverAward(id: Ref<DiscoverAwardId | null>) {
  const session = useDiscoverSession()
  const cache = computed(() => session.value?.awards)
  const catalog = computed(() => cache.value?.catalog.value ?? null)
  const award = computed(() => catalog.value?.find((award) => award.id === id.value) ?? null)
  const error = ref(false)
  const activeWindows = computed(() => (id.value ? (cache.value?.activeWindows.get(id.value) ?? 0) : 0))
  let visit = 0

  async function refreshCatalog() {
    const current = session.value
    if (!current || !id.value) return
    error.value = false
    try {
      await loadAwardCatalog(current)
    } catch {
      if (isCurrentSession(current) && !catalog.value) error.value = true
    }
  }

  watch(
    [session, id],
    ([current]) => {
      error.value = false
      visit = current ? ++current.awards.visit : 0
      void refreshCatalog()
    },
    { immediate: true, flush: 'sync' },
  )

  function entry(year: number) {
    return id.value ? cache.value?.years.get(awardYearKey(id.value, year)) : undefined
  }

  function booksFor(year: number): DiscoverItem[] {
    const books = entry(year)?.books ?? empty
    const dismissals = session.value?.dismissals.value
    return books.some((book) => isDismissed(dismissals, book)) ? books.filter((book) => !isDismissed(dismissals, book)) : books
  }

  function failed(year: number): boolean {
    const state = entry(year)
    return !!state?.failedWindow && !state.pending
  }

  function loading(year: number): boolean {
    const state = entry(year)
    return !!state?.pending && !state.books
  }

  function loadNearby(visible: DiscoverAwardYearSummary[], first: number, last: number) {
    const current = session.value
    const selected = award.value
    const capacity = MAX_ACTIVE_WINDOWS - activeWindows.value
    if (!current || !selected || !visible.length || capacity <= 0) return
    const windows = awardWindows(selected.years, visible, first, last, (year) => {
      const state = entry(year)
      return !state?.pending && (!state || state.visit < visit)
    })
    for (const window of windows.slice(0, capacity)) void loadWindow(current, selected.id, window)
  }

  function retryYear(year: number) {
    const current = session.value
    const selected = award.value
    const failedWindow = entry(year)?.failedWindow
    if (!current || !selected || !failedWindow || activeWindows.value >= MAX_ACTIVE_WINDOWS) return
    const failedYears = new Set(failedWindow)
    const windows = awardWindows(
      selected.years,
      selected.years,
      0,
      selected.years.length - 1,
      (candidate) => failedYears.has(candidate) && failed(candidate),
    )
    const window = windows.find((range) => range.includes(year))
    if (window) void loadWindow(current, selected.id, window)
  }

  function displayedBook(book: DiscoverItem) {
    return currentBook(session.value, book)
  }

  return {
    session,
    catalog,
    award,
    error,
    activeWindows,
    retryBusy: computed(() => activeWindows.value >= MAX_ACTIVE_WINDOWS),
    refreshCatalog,
    loadNearby,
    booksFor,
    failed,
    loading,
    retryYear,
    displayedBook,
  }
}
