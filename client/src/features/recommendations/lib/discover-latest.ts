import type { DiscoverLatestCard, DiscoverLatestReason } from '@bookorbit/types'

export type LatestTranslate = (key: string, params?: Record<string, unknown>) => string

export interface LatestText {
  key: string
  params?: Record<string, string | number>
}

const DAY_MS = 86_400_000

function elapsedDays(datedAt: string, now: Date | number): number {
  const time = typeof now === 'number' ? now : now.getTime()
  return Math.floor((time - Date.parse(datedAt)) / DAY_MS)
}

export function latestAge(card: Pick<DiscoverLatestCard, 'dated' | 'datedAt'>, now: Date | number = Date.now()): LatestText {
  if (card.dated === 'year') {
    const year = new Date(card.datedAt).getUTCFullYear()
    return Number.isFinite(year) ? { key: 'recommendations.latest.age.year', params: { year } } : { key: 'recommendations.latest.age.today' }
  }
  const days = elapsedDays(card.datedAt, now)
  if (!Number.isFinite(days) || days <= 0) return { key: 'recommendations.latest.age.today' }
  if (days === 1) return { key: 'recommendations.latest.age.yesterday' }
  if (days < 7) return { key: 'recommendations.latest.age.days', params: { count: days } }
  if (days < 30) return { key: 'recommendations.latest.age.weeks', params: { count: Math.floor(days / 7) } }
  if (days < 365) return { key: 'recommendations.latest.age.months', params: { count: Math.floor(days / 30) } }
  return { key: 'recommendations.latest.age.years', params: { count: Math.floor(days / 365) } }
}

export function latestAgeText(
  t: LatestTranslate,
  card: Pick<DiscoverLatestCard, 'dated' | 'datedAt'> & { kind?: DiscoverLatestCard['kind']; id?: string },
  now: Date | number = Date.now(),
): string {
  // A Reddit row is read again each week, so it says how fresh its threads are rather than a day count.
  if (card.id?.startsWith('list:reddit:') && card.dated !== 'year' && elapsedDays(card.datedAt, now) < 7)
    return t('recommendations.latest.age.thisWeek')
  const age = latestAge(card, now)
  const text = t(age.key, age.params)
  return card.dated === 'first_seen' && card.kind !== 'made' ? t('recommendations.latest.age.seen', { age: text }) : text
}

export function latestReason(reason: DiscoverLatestReason): LatestText {
  switch (reason.kind) {
    case 'rated':
      return { key: 'recommendations.latest.reason.rated', params: { title: reason.title, rating: reason.rating } }
    case 'finished':
      return { key: 'recommendations.latest.reason.finished', params: { title: reason.title } }
    case 'liked':
      return { key: 'recommendations.latest.reason.liked', params: { title: reason.title } }
    case 'reading':
      return { key: 'recommendations.latest.reason.reading', params: { title: reason.title } }
    case 'seed':
      return { key: 'recommendations.latest.reason.seed', params: { title: reason.title } }
  }
}
