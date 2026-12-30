import type { DiscoverReviewFetching } from '@bookorbit/types'
import { computed, ref, shallowRef } from 'vue'

import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { fetchReviewFetching, saveReviewFetching } from '../api/review-fetching'

type NumberInput = number | ''

export interface ReviewFetchingDraft extends Pick<DiscoverReviewFetching['settings'], 'goodreadsReviews'> {
  redditReadsPerMonth: NumberInput
  redditBooksPerDay: NumberInput
}

export const reviewFetchingRanges = {
  redditReadsPerMonth: { min: 0, max: 2_147_483_647 },
  redditBooksPerDay: { min: 0, max: 500 },
}

function inRange(field: keyof typeof reviewFetchingRanges, value: NumberInput): value is number {
  const { min, max } = reviewFetchingRanges[field]
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

export function useReviewFetchingSettings() {
  const saved = shallowRef<DiscoverReviewFetching | null>(null)
  const loadFailed = ref(false)
  const saveFailed = ref(false)
  const restarting = ref(false)
  const { draft, changes, unsaved, reset } = useSettingsDraft<ReviewFetchingDraft>(() => {
    const settings = saved.value?.settings
    if (!settings) return null
    return { ...settings, redditReadsPerMonth: settings.redditReadsPerMonth ?? '' }
  })
  const invalid = computed(() => {
    const edited = draft.value
    return (
      edited !== null &&
      (!inRange('redditBooksPerDay', edited.redditBooksPerDay) ||
        (edited.redditReadsPerMonth !== '' && !inRange('redditReadsPerMonth', edited.redditReadsPerMonth)))
    )
  })
  async function load(): Promise<void> {
    loadFailed.value = false
    try {
      saved.value = await fetchReviewFetching()
    } catch {
      loadFailed.value = true
    }
  }

  async function save(): Promise<boolean> {
    saveFailed.value = false
    if (invalid.value || restarting.value) return false
    const { goodreadsReviews, redditReadsPerMonth, redditBooksPerDay } = changes.value
    const patch: Partial<DiscoverReviewFetching['settings']> = {}
    if (typeof goodreadsReviews === 'boolean') patch.goodreadsReviews = goodreadsReviews
    if (redditReadsPerMonth !== undefined) patch.redditReadsPerMonth = redditReadsPerMonth === '' ? null : redditReadsPerMonth
    if (typeof redditBooksPerDay === 'number') patch.redditBooksPerDay = redditBooksPerDay
    try {
      saved.value = await saveReviewFetching(patch)
      reset()
      return true
    } catch {
      saveFailed.value = true
      return false
    }
  }

  async function restart(): Promise<void> {
    if (restarting.value) return
    restarting.value = true
    saveFailed.value = false
    try {
      saved.value = await saveReviewFetching({ restartGoodreads: true })
    } catch {
      saveFailed.value = true
    } finally {
      restarting.value = false
    }
  }

  function discard(): void {
    saveFailed.value = false
    reset()
  }

  return { saved, draft, loadFailed, saveFailed, restarting, unsaved, invalid, load, save, restart, discard }
}
