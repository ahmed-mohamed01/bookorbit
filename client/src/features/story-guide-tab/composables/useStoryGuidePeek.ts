import { inject, provide, type InjectionKey } from 'vue'
import type { ForkStoryGuidePeekTarget } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'
import { fetchStoryGuidePeek } from '../api/story-guide-peek.api'
import type { FactPlace } from '../lib/story-guide-series'
import { peekPlace, peekPlaceKey, storyGuidePeekRoute, type StoryGuidePeekContext } from '../lib/story-guide-peek'

const PEEK_CONTEXT: InjectionKey<() => StoryGuidePeekContext | null> = Symbol('story-guide-peek')
type PlaceOpener = (to: RouteLocationRaw) => boolean
const PLACE_OPENER: InjectionKey<PlaceOpener> = Symbol('story-guide-place-opener')
/** Matches the server's per-request cap. */
const MAX_PLACES = 12
const MAX_CACHED = 200
const cache = new Map<string, Promise<ForkStoryGuidePeekTarget | null>>()

function remember(key: string, target: Promise<ForkStoryGuidePeekTarget | null>) {
  cache.set(key, target)
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
}

/** Identifies an info box line across re-renders, which rebuild the place objects. */
export function factPlaceKey({ label, origin, through }: FactPlace): string {
  return JSON.stringify([label, origin?.book, origin?.at, origin?.open, through])
}

export function provideStoryGuidePeek(context: () => StoryGuidePeekContext | null) {
  provide(PEEK_CONTEXT, context)
}

/** Lets a host open a place itself, such as a jump inside the open reader; returning true stops the link. */
export function provideStoryGuidePlaceOpener(open: PlaceOpener) {
  provide(PLACE_OPENER, open)
}

export function useStoryGuidePlaceOpener(): PlaceOpener | null {
  return inject(PLACE_OPENER, null)
}

/** Resolves an info box's places to reader routes by `factPlaceKey`, once per found place; a place that cannot open gets none. */
export function useStoryGuidePeek() {
  const context = inject(PEEK_CONTEXT, () => null)

  async function routes(places: FactPlace[]): Promise<Map<string, RouteLocationRaw>> {
    const guide = context()
    const found = new Map<string, RouteLocationRaw>()
    if (!guide) return found
    const linked = places
      .flatMap((place) => {
        const request = place.origin ? peekPlace(place.origin, guide.position) : place.through ? { s: place.through.s } : null
        return request ? [{ place, request }] : []
      })
      .slice(0, MAX_PLACES)
    const requests = linked.map(({ request }) => request)
    const keys = requests.map((request) => peekPlaceKey(guide.fileId, request))
    const missing = [...new Set(keys.filter((key) => !cache.has(key)))]
    if (missing.length) {
      const batch = fetchStoryGuidePeek(
        guide.fileId,
        missing.map((key) => requests[keys.indexOf(key)]!),
      ).catch(() => missing.map(() => null))
      missing.forEach((key, i) => {
        const target = batch.then((targets) => targets[i] ?? null)
        remember(key, target)
        // Only found places are remembered: a book imported or shared later, or a failed read, gets asked again.
        void target.then((found) => {
          if (!found && cache.get(key) === target) cache.delete(key)
        })
      })
    }
    const targets = await Promise.all(keys.map((key) => cache.get(key) ?? Promise.resolve(null)))
    linked.forEach(({ place }, i) => {
      const target = targets[i]
      if (target) found.set(factPlaceKey(place), storyGuidePeekRoute(target, place.label, guide.bookId))
    })
    return found
  }

  return { routes }
}

export function clearStoryGuidePeekCache() {
  cache.clear()
}
