import { computed, ref, shallowRef, watch } from 'vue'
import type { DiscoverLatestCardPage, DiscoverLatestResponse } from '@bookorbit/types'
import { fetchDiscoverLatest, fetchDiscoverLatestCard, markDiscoverLatestOpened } from '../api/discover'
import { isDismissed } from './useDiscoverDismissals'
import { isCurrentSession, useDiscoverSession, type DiscoverSession } from './discover-session'

const FEED_CACHE_MS = 5 * 60_000
const cache = new WeakMap<DiscoverSession, { answer: DiscoverLatestResponse; loadedAt: number }>()

export type DiscoverLatestCardState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'

export function useDiscoverLatest() {
  const session = useDiscoverSession()
  const feed = shallowRef<DiscoverLatestResponse | null>(session.value ? (cache.get(session.value)?.answer ?? null) : null)
  const loading = ref(false)
  const error = ref(false)
  const card = shallowRef<DiscoverLatestCardPage | null>(null)
  const cardState = ref<DiscoverLatestCardState>('idle')
  const cardPage = ref(1)
  let feedFlight = 0
  let cardFlight = 0
  let currentId: string | null = null

  function current(owner: typeof session.value) {
    return !owner || isCurrentSession(owner)
  }

  async function load() {
    const owner = session.value
    const flight = ++feedFlight
    loading.value = true
    error.value = false
    try {
      const answer = await fetchDiscoverLatest()
      if (flight !== feedFlight || !current(owner)) return
      if (owner) cache.set(owner, { answer, loadedAt: Date.now() })
      feed.value = answer
    } catch {
      if (flight === feedFlight && current(owner)) error.value = true
    } finally {
      if (flight === feedFlight) loading.value = false
    }
  }

  function refresh() {
    void load()
  }

  function ensure() {
    const owner = session.value
    const cached = owner && cache.get(owner)
    if (!loading.value && (!feed.value || (cached && Date.now() - cached.loadedAt >= FEED_CACHE_MS))) refresh()
  }

  function markOpened(id: string) {
    void markDiscoverLatestOpened(id).catch(() => undefined)
  }

  async function open(id: string, page = 1, refresh = false) {
    if (!refresh && currentId === id && cardPage.value === page && (cardState.value === 'ready' || cardState.value === 'loading')) return
    const owner = session.value
    // Paging within a card is not a new open; opening it again later is.
    if (currentId !== id) markOpened(id)
    currentId = id
    cardPage.value = page
    if (!refresh || !card.value) {
      card.value = null
      cardState.value = 'loading'
    }
    const flight = ++cardFlight
    try {
      const answer = await fetchDiscoverLatestCard(id, page)
      if (flight !== cardFlight || !current(owner)) return
      if (!answer) {
        cardState.value = 'not-found'
        return
      }
      card.value = answer
      cardPage.value = answer.page
      cardState.value = 'ready'
    } catch {
      if (flight === cardFlight && current(owner)) cardState.value = 'error'
    }
  }

  function close() {
    cardFlight += 1
    currentId = null
    card.value = null
    cardState.value = 'idle'
    cardPage.value = 1
  }

  function retry() {
    if (currentId) void open(currentId, cardPage.value)
  }

  function reloadAfterUnhide() {
    if (feed.value || loading.value) refresh()
    if (currentId) void open(currentId, cardPage.value, true)
  }

  watch(
    session,
    () => {
      feedFlight += 1
      feed.value = null
      loading.value = false
      error.value = false
      close()
    },
    { flush: 'sync' },
  )

  const items = computed(() =>
    [...(card.value?.best ?? []), ...(card.value?.rest ?? [])].filter((book) => !isDismissed(session.value?.dismissals.value, book)),
  )

  return {
    feed,
    loading,
    error,
    refresh,
    ensure,
    reloadAfterUnhide,
    card,
    cardState,
    cardPage,
    items,
    open,
    close,
    retry,
  }
}
