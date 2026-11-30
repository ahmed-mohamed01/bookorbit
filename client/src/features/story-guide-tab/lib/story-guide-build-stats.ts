import type { ForkStoryGuideBuildStats } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'
import { storyGuideDollars } from '@/features/story-guide/lib/story-guide-copy'

const t = i18n.global.t

export interface StoryGuideBuildStatsView {
  time: string
  /** Set when part of the time was estimated from learned rates. */
  timeNote: string | null
  cost: string | null
}

/** "<1 min", "44 min" or "1 h 5 min". */
export function storyGuideBuildTime(seconds: number): string {
  if (seconds < 60) return t('book.detail.storyGuideTab.buildStats.underMinute')
  const total = Math.round(seconds / 60)
  if (total < 60) return t('book.detail.storyGuideTab.buildStats.minutes', { minutes: formatNumber(total) })
  const hours = formatNumber(Math.floor(total / 60))
  const minutes = total % 60
  if (minutes === 0) return t('book.detail.storyGuideTab.buildStats.hours', { hours })
  return t('book.detail.storyGuideTab.buildStats.hoursMinutes', { hours, minutes: formatNumber(minutes) })
}

export function storyGuideBuildStatsView(build: ForkStoryGuideBuildStats): StoryGuideBuildStatsView {
  const time = storyGuideBuildTime(build.seconds)
  return {
    time: build.estimated ? t('book.detail.storyGuideTab.buildStats.estimated', { time }) : time,
    timeNote: build.estimated ? t('book.detail.storyGuideTab.buildStats.estimatedNote') : null,
    cost: typeof build.cost === 'number' ? storyGuideDollars(build.cost) : null,
  }
}
