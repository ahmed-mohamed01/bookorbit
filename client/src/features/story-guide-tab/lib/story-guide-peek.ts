import type { ForkStoryGuideOrigin, ForkStoryGuidePeekPlace, ForkStoryGuidePeekTarget } from '@bookorbit/types'
import type { LocationQuery, RouteLocationAsRelativeGeneric, RouteLocationRaw, RouteParamsGeneric } from 'vue-router'
import { peekLocation } from '@/features/book/lib/peek-files'

const STORY_GUIDE_PEEK_FROM = 'story-guide'

/** The guide a fact info box belongs to: the book page it came from, its source file and series position. */
export interface StoryGuidePeekContext {
  bookId: number
  fileId: number
  position?: number
}

/**
 * The server request for a place; the guide's own book goes without a series position. A place lands on
 * its `open` anchor when it has one, else at the start of its section: `at` is where the unit ends, so
 * its quote would land past the passage.
 */
export function peekPlace({ book, at, open }: ForkStoryGuideOrigin, position?: number): ForkStoryGuidePeekPlace {
  const place = open && 'q' in open ? { s: open.s, o: open.o, q: open.q } : { s: (open ?? at).s }
  return book === position ? place : { book, ...place }
}

export function peekPlaceKey(fileId: number, place: ForkStoryGuidePeekPlace): string {
  return [fileId, place.book ?? '', place.s, place.o ?? '', place.q ?? ''].join('|')
}

/** Opens the reader in Peek mode at the target, remembering the place label, how precisely it lands and the guide's book for the notice. */
export function storyGuidePeekRoute(target: ForkStoryGuidePeekTarget, place: string, guideBookId: number): RouteLocationRaw {
  const reader = peekLocation(target.bookId, { id: target.fileId, format: target.format }) as RouteLocationAsRelativeGeneric
  return {
    ...reader,
    query: {
      ...reader.query,
      cfi: target.cfi,
      from: STORY_GUIDE_PEEK_FROM,
      guide: String(guideBookId),
      place,
      precision: target.precision,
    },
  }
}

export interface StoryGuidePeekNotice {
  place: string
  guideBookId: number
  precision: ForkStoryGuidePeekTarget['precision']
}

function single(value: LocationQuery[string] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value
  return first ?? undefined
}

/** The notice to show in the reader, only while it peeks from the story guide. */
export function storyGuidePeekNotice(query: LocationQuery): StoryGuidePeekNotice | null {
  if (single(query.mode) !== 'peek' || single(query.from) !== STORY_GUIDE_PEEK_FROM) return null
  const place = single(query.place)?.trim()
  const guideBookId = Number(single(query.guide))
  if (!place || !Number.isSafeInteger(guideBookId) || guideBookId <= 0) return null
  return { place, guideBookId, precision: single(query.precision) === 'chapter' ? 'chapter' : 'exact' }
}

export function storyGuideRoute(bookId: number): RouteLocationRaw {
  return { name: 'book-detail', params: { bookId }, query: { tab: 'story-guide' } }
}

/** Whether a resolved route is the guide tab of `bookId`, as `storyGuideRoute` opens it. */
export function isStoryGuideRoute(route: { name?: unknown; params: RouteParamsGeneric; query: LocationQuery }, bookId: number): boolean {
  return route.name === 'book-detail' && single(route.params.bookId) === String(bookId) && single(route.query.tab) === 'story-guide'
}
