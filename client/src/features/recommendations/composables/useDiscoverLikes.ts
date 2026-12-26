import { toast } from 'vue-sonner'
import { i18n } from '@/i18n'
import type { DiscoverItem } from '@bookorbit/types'
import { likeDiscoverBook, unlikeDiscoverBook } from '../api/discover'
import { isCurrentSession, useDiscoverSession } from './discover-session'

/** "More like this": a liked book seeds the reader's next picks. Pages loaded earlier keep the choice through the session. */
export function useDiscoverLikes() {
  const session = useDiscoverSession()

  function isLiked(book: DiscoverItem): boolean {
    return session.value?.likes.get(book.workKey) ?? book.liked === true
  }

  async function toggleLike(book: DiscoverItem): Promise<void> {
    const current = session.value
    if (!current) return
    const liked = !isLiked(book)
    current.likes.set(book.workKey, liked)
    try {
      if (liked) await likeDiscoverBook(book)
      else await unlikeDiscoverBook(book.workKey)
      if (isCurrentSession(current) && liked) toast(i18n.global.t('recommendations.liked'))
    } catch {
      if (!isCurrentSession(current)) return
      current.likes.set(book.workKey, !liked)
      toast.error(i18n.global.t('recommendations.likeFailed'))
    }
  }

  return { isLiked, toggleLike }
}
