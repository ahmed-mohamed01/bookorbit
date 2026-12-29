import {
  languageSubtagOf,
  type BookRequestAvailability,
  type BookRequestSubmitResult,
  type DiscoverArticleBook,
  type DiscoverFormatState,
  type DiscoverItem,
  type MetadataCandidate,
} from '@bookorbit/types'
import { pairSubmission } from '@/features/book-requests/requestPair'
import { activeRequestId, httpsCoverUrl } from './discover-books'

function availability(format: DiscoverFormatState): BookRequestAvailability {
  const requestId = activeRequestId(format)
  return {
    ownedBookId: format.ownedBookId,
    existingRequestId: requestId,
    existingRequestStatus: requestId === null ? null : format.requestStatus,
    alreadySubscribed: requestId !== null,
  }
}

export function discoverRequestPlan(book: DiscoverItem) {
  return pairSubmission({ ebook: availability(book.ebook), audiobook: availability(book.audiobook) })
}

export function articleRequestKey(book: DiscoverArticleBook) {
  return JSON.stringify([book.title, book.author])
}

export function requestCandidate(book: DiscoverItem): MetadataCandidate {
  return {
    provider: 'audible',
    providerId: book.audibleId ?? book.workKey,
    title: book.title,
    subtitle: book.subtitle ?? undefined,
    authors: book.authors,
    seriesName: book.seriesName ?? undefined,
    seriesIndex: book.seriesIndex ?? undefined,
    publishedYear: book.year ?? undefined,
    isbn13: book.isbn13 ?? undefined,
    coverUrl: httpsCoverUrl(book.coverUrl) ?? undefined,
  }
}

export function requestLanguage(book: DiscoverItem): string | null {
  return languageSubtagOf(book.language)
}

export function submittedFormat(result: BookRequestSubmitResult, previous: DiscoverFormatState): DiscoverFormatState {
  return { ...previous, requestId: result.request.id, requestStatus: result.request.status }
}
