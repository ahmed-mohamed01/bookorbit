import { effectScope, shallowReactive, shallowRef, watch } from 'vue'
import type { BookRequestMediaKind, DiscoverItem, DiscoverOpinionsResponse, RecommendationsResponse, RequestDestination } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import type { DiscoverFormats } from '../lib/discover-books'
import { createAwardCache } from './discover-award-cache'
import type { DismissedSeries } from './useDiscoverDismissals'
import type { DiscoverHistoryPosition } from './useDiscoverHistory'

function createSession() {
  return {
    restricted: shallowRef(false),
    change: shallowRef<{ book: DiscoverItem; previous: RecommendationsResponse } | null>(null),
    formats: shallowReactive(new Map<string, { formats: DiscoverFormats; stamp: number }>()),
    formatStamp: 0,
    awards: createAwardCache(),
    opinions: shallowReactive(new Map<string, DiscoverOpinionsResponse | 'loading' | 'failed' | null>()),
    // Works whose AI summary is being written after the reader expanded the block.
    summarizing: shallowReactive(new Set<string>()),
    discoverHistory: new Map<number | string, DiscoverHistoryPosition>(),
    dismissals: shallowRef(new Map<string, DismissedSeries | null>()),
    // Likes changed since the page loaded, over each item's own `liked`.
    likes: shallowReactive(new Map<string, boolean>()),
    // Shared between the feed and a taste's own page, which are separate components.
    tasteHidden: shallowReactive(new Map<string, boolean>()),
    tasteSaving: shallowReactive(new Set<string>()),
    // Counts saves started, so a list asked for before one is known to be older than its mark.
    tasteSaves: shallowRef(0),
    // Counts tastes shown again, whose rows a page loaded meanwhile does not have.
    tasteShown: shallowRef(0),
    // Asks the For you page, a separate component, to take the focus once it shows.
    focusFeed: shallowRef(false),
    // Set once "Your picks" turned out to have nothing to offer.
    noPicks: shallowRef(false),
    saved: shallowReactive(new Map<string, boolean>()),
    saving: shallowReactive(new Set<string>()),
    savedBookKeys: new Map<string, string>(),
    savedRevision: shallowRef(0),
    handledRatings: shallowReactive(new Set<number>()),
    pending: shallowRef<string | null>(null),
    progress: shallowRef<{ index: number; total: number } | null>(null),
    destinations: {} as Partial<Record<BookRequestMediaKind, RequestDestination>>,
  }
}

export type DiscoverSession = ReturnType<typeof createSession>

const session = shallowRef<DiscoverSession | null>(null)
let watching = false

export function useDiscoverSession() {
  if (!watching) {
    watching = true
    const { user } = useAuth()
    effectScope(true).run(() => {
      watch(
        () => user.value?.id,
        (id) => {
          session.value = id == null ? null : createSession()
        },
        { immediate: true, flush: 'sync' },
      )
    })
  }
  return session
}

export function isCurrentSession(current: DiscoverSession): boolean {
  return session.value === current
}

export function rememberFormats(current: DiscoverSession, workKey: string, { ebook, audiobook }: DiscoverFormats, stamp = ++current.formatStamp) {
  if ((current.formats.get(workKey)?.stamp ?? 0) <= stamp) current.formats.set(workKey, { formats: { ebook, audiobook }, stamp })
}

export function currentBook<T extends DiscoverFormats & { workKey: string }>(current: DiscoverSession | null, book: T): T {
  const formats = current?.formats.get(book.workKey)?.formats
  return formats ? { ...book, ebook: formats.ebook, audiobook: formats.audiobook } : book
}
