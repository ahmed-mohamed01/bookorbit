import { computed, type ShallowRef } from 'vue'
import type { RecommendationsResponse } from '@bookorbit/types'
import { toast } from 'vue-sonner'
import { i18n } from '@/i18n'
import { savePersonalRating } from '@/features/book/lib/personal-rating'
import { skipDiscoverRating } from '../api/discover'
import { isCurrentSession, type DiscoverSession } from './discover-session'

export function useDiscoverRatings(
  session: ShallowRef<DiscoverSession | null>,
  snapshot: ShallowRef<RecommendationsResponse | null>,
  skipError: () => string,
) {
  const rateBooks = computed(() => (snapshot.value?.rateNext ?? []).slice(0, 3).filter(({ bookId }) => !session.value?.handledRatings.has(bookId)))

  async function submit(bookId: number, rating: number | null) {
    const current = session.value
    if (!current || !rateBooks.value.some((book) => book.bookId === bookId)) return

    current.handledRatings.add(bookId)
    try {
      if (rating === null) await skipDiscoverRating(bookId)
      else await savePersonalRating(bookId, rating)
    } catch {
      current.handledRatings.delete(bookId)
      if (isCurrentSession(current)) toast.error(rating === null ? skipError() : i18n.global.t('book.bulkActions.ratingFailed'))
    }
  }

  return { rateBooks, submit }
}
