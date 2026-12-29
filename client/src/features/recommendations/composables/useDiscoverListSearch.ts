import { shallowRef, watch, type Ref } from 'vue'
import type { DiscoverItem, DiscoverWebArticle } from '@bookorbit/types'
import { fetchDiscoverLatestCard } from '../api/discover'
import { matchesBook } from '../lib/discover-rows'

export function useDiscoverListSearch(id: Readonly<Ref<string | null>>, query: Readonly<Ref<string>>, pageCount: Readonly<Ref<number>>) {
  const results = shallowRef<DiscoverItem[] | null>(null)
  const articleEntries = shallowRef<DiscoverWebArticle['entries'] | null>(null)
  const loading = shallowRef(false)
  const error = shallowRef(false)
  const revision = shallowRef(0)

  watch(
    [id, query, pageCount, revision],
    ([id, value, pages], _, onCleanup) => {
      const needle = value.trim()
      results.value = null
      articleEntries.value = null
      loading.value = false
      error.value = false
      if (!id || !needle || pages < 2) return

      const controller = new AbortController()
      const timer = setTimeout(() => void search(id, needle, pages, controller.signal), 250)
      loading.value = true
      onCleanup(() => {
        clearTimeout(timer)
        controller.abort()
      })
    },
    { immediate: true },
  )

  async function search(cardId: string, needle: string, pages: number, signal: AbortSignal) {
    const found = new Map<string, DiscoverItem>()
    const entries: DiscoverWebArticle['entries'] = []
    try {
      for (let index = 1; index <= pages && !signal.aborted; index++) {
        const page = await fetchDiscoverLatestCard(cardId, index, signal)
        if (!page) break
        for (const book of [...page.best, ...page.rest]) {
          if (matchesBook(book, needle)) found.set(book.workKey, book)
        }
        entries.push(...(page.article?.entries ?? []))
        if (index >= page.pageCount) break
      }
      if (!signal.aborted) {
        articleEntries.value = entries
        results.value = [...found.values()]
      }
    } catch {
      if (!signal.aborted) error.value = true
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  function retry() {
    revision.value += 1
  }

  return { results, articleEntries, loading, error, retry }
}
