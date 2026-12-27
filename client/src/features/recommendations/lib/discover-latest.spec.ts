import type { DiscoverLatestCard } from '@bookorbit/types'
import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { latestAge, latestAgeText, latestReason } from './discover-latest'

const t = i18n.global.t

const now = new Date('2026-12-26T12:00:00.000Z')

function card(extra: Partial<DiscoverLatestCard> = {}): DiscoverLatestCard {
  return {
    id: 'list:npr:sff:2026',
    kind: 'list',
    source: 'npr',
    sourceName: 'NPR Books We Love: Sci-fi & fantasy',
    title: 'NPR Books We Love 2026',
    datedAt: '2026-12-26T09:00:00.000Z',
    dated: 'published',
    covers: [],
    total: 10,
    matched: 3,
    inLibrary: 1,
    ...extra,
  }
}

function daysAgo(days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString()
}

describe('discover latest wording', () => {
  it('scales a published date from today to years', () => {
    expect(latestAgeText(t, card({ datedAt: daysAgo(0) }), now)).toBe('today')
    expect(latestAgeText(t, card({ datedAt: daysAgo(1) }), now)).toBe('yesterday')
    expect(latestAgeText(t, card({ datedAt: daysAgo(3) }), now)).toBe('3 days ago')
    expect(latestAgeText(t, card({ datedAt: daysAgo(14) }), now)).toBe('2 weeks ago')
    expect(latestAgeText(t, card({ datedAt: daysAgo(120) }), now)).toBe('4 months ago')
    expect(latestAgeText(t, card({ datedAt: daysAgo(400) }), now)).toBe('1 year ago')
  })

  it('marks a first-seen date and shows only the year when that is all the source knows', () => {
    expect(latestAgeText(t, card({ dated: 'first_seen', datedAt: daysAgo(3) }), now)).toBe('seen 3 days ago')
    expect(latestAge(card({ dated: 'year', datedAt: '2026-01-01T00:00:00.000Z' }), now)).toEqual({
      key: 'recommendations.latest.age.year',
      params: { year: 2026 },
    })
    expect(latestAgeText(t, card({ dated: 'year', datedAt: '2026-01-01T00:00:00.000Z' }), now)).toBe('2026')
  })

  it('says this week on a Reddit row read in the past seven days', () => {
    expect(latestAgeText(t, { ...card({ dated: 'published', datedAt: daysAgo(3) }), id: 'list:reddit:sub:litrpg' }, now)).toBe('this week')
    expect(latestAgeText(t, { ...card({ dated: 'published', datedAt: daysAgo(9) }), id: 'list:reddit:sub:litrpg' }, now)).toBe('1 week ago')
  })

  it('words the supplied reason', () => {
    expect(latestReason({ kind: 'finished', title: 'Mistborn' })).toEqual({
      key: 'recommendations.latest.reason.finished',
      params: { title: 'Mistborn' },
    })
    expect(latestReason({ kind: 'liked', title: 'Mistborn' })).toEqual({
      key: 'recommendations.latest.reason.liked',
      params: { title: 'Mistborn' },
    })
    expect(latestReason({ kind: 'reading', title: 'Mistborn' })).toEqual({
      key: 'recommendations.latest.reason.reading',
      params: { title: 'Mistborn' },
    })
    expect(latestReason({ kind: 'seed', title: 'Mistborn' })).toEqual({
      key: 'recommendations.latest.reason.seed',
      params: { title: 'Mistborn' },
    })
  })
})
