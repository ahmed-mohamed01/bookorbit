// Fork: the reviews page's own logic: whose review comes first, which sources a filter offers, and how a summary point is read.
import type { DiscoverReaderReview, DiscoverSiteReview } from '@bookorbit/types'

export type ReviewSource = 'audible' | DiscoverSiteReview['source']
export type ReviewFilter = 'all' | ReviewSource | 'reddit'
export const REVIEW_SORTS = ['helpful', 'newest', 'critical'] as const
export type ReviewSort = (typeof REVIEW_SORTS)[number]
export const REVIEW_SOURCES: readonly ReviewSource[] = ['audible', 'hardcover', 'goodreads']

/** One review card, whichever site it came from. Hardcover and Goodreads send no title, date or parts. */
export interface ReviewCard {
  key: string
  source: ReviewSource
  title: string
  body: string
  rating: number
  story: number | null
  performance: number | null
  submittedAt: string
  critical: boolean
}

export function reviewCards(audible: readonly DiscoverReaderReview[], sites: readonly DiscoverSiteReview[]): ReviewCard[] {
  const seen = new Set<string>()
  return [
    ...audible.map((review): ReviewCard => ({
      key: `audible:${review.submittedAt}:${review.rating}:${review.title}:${review.body}`,
      source: 'audible',
      title: review.title.trim(),
      body: review.body.trim(),
      rating: review.rating,
      story: review.story,
      performance: review.performance,
      submittedAt: review.submittedAt,
      critical: review.kind === 'critical',
    })),
    ...[...sites]
      .sort((a, b) => b.likes - a.likes)
      .map((review): ReviewCard => ({
        key: `${review.source}:${review.id}`,
        source: review.source,
        title: '',
        body: review.body.trim(),
        rating: review.rating,
        story: null,
        performance: null,
        submittedAt: '',
        critical: false,
      })),
  ].filter(({ key }) => !seen.has(key) && seen.add(key))
}

/** A site's own critical picks, and any review of three stars or fewer. */
export const isCritical = (card: ReviewCard) => card.critical || card.rating <= 3

/** Each source keeps its own order and takes turns, so no site fills the first cards. */
function takeTurns(cards: readonly ReviewCard[]): ReviewCard[] {
  const lists = REVIEW_SOURCES.map((source) => cards.filter((card) => card.source === source))
  const longest = Math.max(0, ...lists.map((list) => list.length))
  return Array.from({ length: longest }, (_, index) => lists.flatMap((list) => list.slice(index, index + 1))).flat()
}

export function sortReviews(cards: readonly ReviewCard[], sort: ReviewSort): ReviewCard[] {
  const mixed = takeTurns(cards)
  if (sort === 'critical') return mixed.filter(isCritical)
  if (sort === 'helpful') return mixed
  // Undated reviews (Hardcover, Goodreads) follow the dated ones, still taking turns.
  const time = (card: ReviewCard) => Date.parse(card.submittedAt) || 0
  return mixed.sort((a, b) => time(b) - time(a))
}

const TOPIC =
  /\b(plot|pacing|pace|story|characters?|cast|writing|prose|style|tone|narrat(?:ion|ors?)|performance|voices?|themes?|complaints?|criticism|suits|audience|readers|listeners|ending|setting|world|worldbuilding|humou?r|romance|length|production|audio)\b/i

/**
 * A summary point's topic and the rest. Older points have none, and a colon inside a sentence ("It works: mostly") is not
 * one, so a topic is a short capitalised phrase about something reviews discuss. Lectern reads points the same way.
 */
export function pointTopic(point: string): { topic: string | null; text: string } {
  const [, topic = '', text = ''] = /^([^:]+):\s+([^]+)$/.exec(point) ?? []
  const name = topic.trim()
  const isTopic =
    text.trim() && name.length <= 32 && name.split(/\s+/).length <= 4 && !name.includes('.') && /^\p{Lu}/u.test(name) && TOPIC.test(name)
  return isTopic ? { topic: name, text: text.trim() } : { topic: null, text: point }
}

export type Verdict = 'positive' | 'mostlyPositive' | 'mixed' | 'mostlyNegative' | 'negative'

/** The lean in words, by the percent shown so the two never disagree. Null with nothing counted. */
export function verdict({ positive, negative, mixed }: { positive: number; mixed: number; negative: number }): Verdict | null {
  const total = positive + mixed + negative
  if (!total) return null
  if (positive === total) return 'positive'
  if (negative === total) return 'negative'
  if (Math.round((positive * 100) / total) >= 60) return 'mostlyPositive'
  if (Math.round((negative * 100) / total) >= 60) return 'mostlyNegative'
  return 'mixed'
}
