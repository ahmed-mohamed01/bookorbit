import { toast } from 'vue-sonner'
import { i18n } from '@/i18n'
import type { DiscoverItem, RecommendationsResponse } from '@bookorbit/types'
import { dismissDiscoverBook, undoDiscoverDismissal } from '../api/discover'
import { isCurrentSession, type DiscoverSession } from './discover-session'
import { restoreBooks } from '../lib/discover-books'

/** What a dismissal hides beyond its own work: its series, for books by one of its authors. Null once undone. */
export interface DismissedSeries {
  series: string
  authors: readonly string[]
}

function normalizedText(name: string | null): string {
  return (name ?? '')
    .normalize('NFKD')
    .replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}])\p{Mn}+/gu, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

// Match the server's series identity when a provider adds an article or a series suffix.
export function seriesToken(name: string | null): string {
  return normalizedText(name)
    .replace(/^(?:a|an|the) /, '')
    .replace(/(?:^| )(?:series|saga|trilogy|duology|cycle|chronicles)$/, '')
}

// Match the server's author identity (`authorToken` in work-identity.ts).
export function authorToken(name: string): string {
  return normalizedText(name)
    .normalize('NFC')
    .replace(/[^\p{L}\p{Nd}]+/gu, '')
}

export function dismissedSeries({ seriesName, authors }: Pick<DiscoverItem, 'seriesName' | 'authors'>): DismissedSeries {
  return { series: seriesToken(seriesName), authors: authors.map(authorToken).filter(Boolean) }
}

// A series name alone is not unique ("Legacy"), so, as the server's `dismissalFilter`, it hides only books by one of the dismissed book's authors.
function inSeries(dismissal: DismissedSeries, { seriesName, authors }: Pick<DiscoverItem, 'seriesName' | 'authors'>): boolean {
  const series = seriesToken(seriesName)
  return !!series && series === dismissal.series && authors.some((author) => dismissal.authors.includes(authorToken(author)))
}

export function isDismissed(
  dismissals: ReadonlyMap<string, DismissedSeries | null> | undefined,
  book: Pick<DiscoverItem, 'workKey' | 'seriesName' | 'authors'>,
) {
  if (!dismissals) return false
  if (dismissals.get(book.workKey) != null) return true
  return [...dismissals.values()].some((dismissal) => !!dismissal && inSeries(dismissal, book))
}

function update(current: DiscoverSession, key: string, series: DismissedSeries | null | undefined) {
  const next = new Map(current.dismissals.value)
  if (series === undefined) next.delete(key)
  else next.set(key, series)
  current.dismissals.value = next
}

export function restoreDismissedBooks<T extends RecommendationsResponse>(current: T, previous: T, dismissed: DiscoverItem): T {
  const series = dismissedSeries(dismissed)
  return restoreBooks(current, previous, (book) => book.workKey === dismissed.workKey || inSeries(series, book))
}

export function clearDiscoverDismissal(current: DiscoverSession, workKey: string) {
  if (current.dismissals.value.has(workKey)) update(current, workKey, undefined)
}

function restore(current: DiscoverSession, book: DiscoverItem, previous: RecommendationsResponse | undefined) {
  if (previous) current.change.value = { book, previous }
}

/** [previous] is the browse page to put the book back into on undo; Latest may have none loaded. */
export async function dismissBook(current: DiscoverSession, book: DiscoverItem, previous?: RecommendationsResponse): Promise<void> {
  const key = book.workKey
  if (current.dismissals.value.has(key) || current.pending.value === key) return

  const t = i18n.global.t
  let undone = false
  const series = dismissedSeries(book)
  update(current, key, series)
  let undoRequest: (() => Promise<void>) | undefined
  const notice = toast(t('recommendations.dismissed'), {
    action: {
      label: t('recommendations.undo'),
      onClick: () => {
        if (!isCurrentSession(current) || undone) return
        undone = true
        update(current, key, null)
        restore(current, book, previous)
        void undoRequest?.()
      },
    },
  })

  try {
    const savedKey = await dismissDiscoverBook(book)
    if (!isCurrentSession(current)) {
      toast.dismiss(notice)
      return
    }
    // The server drops a like with the dismissal, and undoing the dismissal does not bring it back.
    current.likes.set(key, false)
    undoRequest = async () => {
      try {
        await undoDiscoverDismissal(savedKey)
        if (!isCurrentSession(current)) return
        update(current, key, undefined)
        restore(current, book, previous)
      } catch {
        if (!isCurrentSession(current)) return
        update(current, key, series)
        toast.error(t('recommendations.undoFailed'))
      }
    }
    if (undone) await undoRequest()
  } catch {
    toast.dismiss(notice)
    if (!isCurrentSession(current)) return
    update(current, key, undefined)
    restore(current, book, previous)
    toast.error(t('recommendations.dismissFailed'))
  }
}
