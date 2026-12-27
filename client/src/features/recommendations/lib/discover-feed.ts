import type { DiscoverItem, DiscoverListId, RecommendationLink } from '@bookorbit/types'
import type { LocationQuery, RouteLocationRaw } from 'vue-router'
import { awardLocation, awardMentions } from './discover-awards'

export const TODAY_SECTION_ID = 'today'

const LIST_IDS: ReadonlySet<string> = new Set<DiscoverListId>(['npr', 'guardian', 'goodreads_choice', 'hardcover'])

export type DiscoverFeedView = 'for_you' | 'lists' | 'saved'
function isDiscoverListId(value: unknown): value is DiscoverListId {
  return typeof value === 'string' && LIST_IDS.has(value)
}

export function feedView(query: LocationQuery): DiscoverFeedView {
  return query.view === 'lists' || query.view === 'saved' ? query.view : 'for_you'
}

/** The stored list a list link names, as the list page opens it; null when the link names no single list. */
function storedListId(link: Extract<RecommendationLink, { kind: 'list' }>): string | null {
  const category = link.key.split(':')[1]
  if (link.list === 'hardcover') return link.key
  if (link.year === null || !category) return null
  if (link.list === 'npr') return `npr:${link.year}:${category}`
  if (link.list === 'goodreads_choice') return `goodreads-choice:${link.year}:${category}`
  return null
}

/** Where an award or list name leads: that award year's page, or that list's own page; null when neither resolves. */
export function linkLocation(link: RecommendationLink): RouteLocationRaw | null {
  if (link.kind === 'award') return awardLocation(link.awardId, link.year)
  const listId = storedListId(link)
  return listId ? { name: 'recommendations-header', params: { id: `latest:list:${listId}` } } : null
}

/** The book's first award, else the first list that the Lists and awards view offers. */
export function bookLink(book: DiscoverItem): RecommendationLink | null {
  const award = awardMentions(book)[0]
  if (award) return { kind: 'award', awardId: award.awardId, year: award.year }
  for (const signal of book.signals ?? []) {
    if (signal.kind === 'list' && signal.link && (signal.link.kind === 'award' || (isDiscoverListId(signal.link.list) && !!signal.link.key)))
      return signal.link
  }
  return null
}
