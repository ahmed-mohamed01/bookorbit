import { activeRequestId, bookState, ownedBookId, type DiscoverFormats } from './discover-books'

export function discoverBookAction(book: DiscoverFormats, canRequest: boolean) {
  const bookId = ownedBookId(book)
  if (bookId !== null) return { kind: 'open', bookId } as const
  if (bookState(book) === 'requested') return { kind: 'requested' } as const
  if (!canRequest) return null

  const labelKey =
    activeRequestId(book.ebook) !== null
      ? 'recommendations.requestAudiobook'
      : activeRequestId(book.audiobook) !== null
        ? 'recommendations.requestEbook'
        : 'recommendations.requestBook'
  return { kind: 'request', labelKey } as const
}
