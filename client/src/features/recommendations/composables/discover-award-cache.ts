import { shallowReactive, shallowRef } from 'vue'
import type { DiscoverAward, DiscoverAwardId, DiscoverItem } from '@bookorbit/types'

interface AwardYearEntry {
  books?: DiscoverItem[]
  pending?: boolean
  failedWindow?: readonly number[]
  visit: number
}

export function awardYearKey(id: DiscoverAwardId, year: number): string {
  return `${id}:${year}`
}

export function createAwardCache() {
  return {
    catalog: shallowRef<DiscoverAward[] | null>(null),
    catalogFlight: null as Promise<void> | null,
    years: shallowReactive(new Map<string, AwardYearEntry>()),
    activeWindows: shallowReactive(new Map<DiscoverAwardId, number>()),
    visit: 0,
  }
}
