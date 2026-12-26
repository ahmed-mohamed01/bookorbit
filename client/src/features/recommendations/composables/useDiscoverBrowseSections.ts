import { computed, shallowRef, watch } from 'vue'
import type { DiscoverBrowseHeader, DiscoverItem, RecommendationsResponse, DiscoverSection } from '@bookorbit/types'
import { isPersonalSection } from '../lib/discover-books'
import type { useDiscoverBrowse } from './useDiscoverBrowse'
import type { useDiscoverSession } from './discover-session'
import { isDismissed, restoreDismissedBooks } from './useDiscoverDismissals'

type BrowseSnapshot = Omit<RecommendationsResponse, 'sections'> & { sections: PanelHeader[] }
type PanelHeader = DiscoverSection & { header: DiscoverBrowseHeader }
const snapshotKeys = new WeakMap<RecommendationsResponse, string>()

export function useDiscoverBrowseSections(
  { response, shownKey, annotationStamp }: ReturnType<typeof useDiscoverBrowse>,
  session: ReturnType<typeof useDiscoverSession>,
) {
  const snapshot = shallowRef<BrowseSnapshot | null>(null)
  watch(
    response,
    (answer) => {
      if (!answer) {
        snapshot.value = null
        return
      }
      const sections = [...answer.pinned, ...answer.headers].map((header): PanelHeader => ({
        ...header,
        kind: header.kind === 'highly_recommended' ? 'list' : header.kind,
        header,
      }))
      const next = { ...answer, sections }
      if (shownKey.value) snapshotKeys.set(next, shownKey.value)
      snapshot.value = next
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => session.value?.change.value,
    (change) => {
      if (!snapshot.value || !change || !response.value || response.value.settings.sourcesOff.includes('for_you')) return
      if (!snapshotKeys.has(change.previous) || snapshotKeys.get(change.previous) !== shownKey.value) return
      const next = restoreDismissedBooks(snapshot.value, change.previous as BrowseSnapshot, change.book)
      if (shownKey.value) snapshotKeys.set(next, shownKey.value)
      snapshot.value = next
    },
    { flush: 'sync' },
  )

  function latestBook(book: DiscoverItem): DiscoverItem {
    const local = session.value?.formats.get(book.workKey)
    if (!local || local.stamp <= annotationStamp(book)) return book
    return {
      ...book,
      ebook: { ...local.formats.ebook, ownedBookId: book.ebook.ownedBookId },
      audiobook: { ...local.formats.audiobook, ownedBookId: book.audiobook.ownedBookId },
    }
  }

  const visible = computed(() =>
    (snapshot.value?.sections ?? []).flatMap((section) => {
      const items = section.items
        .filter((book) => !isPersonalSection(section.kind) || !isDismissed(session.value?.dismissals.value, book))
        .map(latestBook)
      return items.length ? [{ ...section, items }] : []
    }),
  )
  const headers = computed(() =>
    visible.value.map(({ header, items }) => ({
      ...header,
      items,
      total: Math.max(items.length, header.total + items.length - header.items.length),
    })),
  )

  return { snapshot, sections: visible, headers, latestBook }
}
