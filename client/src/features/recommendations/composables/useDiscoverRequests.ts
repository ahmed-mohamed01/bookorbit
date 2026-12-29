import { computed, shallowRef, watch } from 'vue'
import { toast } from 'vue-sonner'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  Permission,
  type BookRequestMediaKind,
  type DiscoverArticleBook,
  type DiscoverItem,
  type DiscoverSection,
} from '@bookorbit/types'
import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useBookRequestVisibility } from '@/features/book-requests/composables/useBookRequestVisibility'
import { useBookRequestSummary } from '@/features/book-requests/composables/useBookRequestSummary'
import { submitFailureText, useRequestSubmission } from '@/features/book-requests/composables/useRequestSubmission'
import { bookState, requestableBooks, type DiscoverFormats } from '../lib/discover-books'
import { articleRequestKey, discoverRequestPlan, requestCandidate, requestLanguage, submittedFormat } from '../lib/discover-request'
import { currentBook, isCurrentSession, rememberFormats, useDiscoverSession, type DiscoverSession } from './discover-session'
import { useDiscoverDestinations } from './useDiscoverDestinations'
import { isDismissed } from './useDiscoverDismissals'

export function useDiscoverRequests(options?: { latestBook: (book: DiscoverItem) => DiscoverItem; restricted: () => boolean }) {
  const t = i18n.global.t
  const session = useDiscoverSession()
  const { hasPermission } = usePermissions()
  const { showBookRequests } = useBookRequestVisibility()
  const { submit, submitPair, submitPairFreeText, lastFailure } = useRequestSubmission()
  const { refreshSummary } = useBookRequestSummary()
  const { prompt, prepareDestinations, chooseDestinations, cancelDestinations } = useDiscoverDestinations()

  const enabled = computed(() => hasPermission(Permission.BookRequestAccess) && showBookRequests.value)
  const progress = computed(() => session.value?.progress.value ?? null)
  const pending = computed(() => session.value?.pending.value ?? null)
  const busy = computed(() => pending.value !== null || progress.value !== null)

  const articleRequests = shallowRef(new Set<string>())
  watch(
    session,
    () => {
      articleRequests.value = new Set()
    },
    { flush: 'sync' },
  )

  watch([session, enabled], cancelDestinations, { flush: 'sync' })

  function latestBook(current: DiscoverSession, book: DiscoverItem) {
    return options ? options.latestBook(book) : currentBook(current, book)
  }

  function maySubmit(current: DiscoverSession): boolean {
    return isCurrentSession(current) && enabled.value && !(options ? options.restricted() : current.restricted.value)
  }

  async function submitBook(current: DiscoverSession, book: DiscoverItem): Promise<'requested' | 'failed' | 'skipped'> {
    const plan = discoverRequestPlan(book)
    if (!maySubmit(current) || plan.kind === 'none') return 'skipped'

    const candidate = requestCandidate(book)
    const work = {
      language: requestLanguage(book),
      providerKey: book.audibleId ? 'audible' : null,
      providerId: book.audibleId,
    }
    function half(kind: BookRequestMediaKind) {
      const destination = current.destinations[kind]
      return { targetLibraryId: destination?.libraryId, targetFolderId: destination?.folderId }
    }

    current.pending.value = book.workKey
    try {
      let formats: DiscoverFormats
      if (plan.kind === 'single') {
        const result = await submit(candidate, { ...work, ...half(plan.mediaKind), mediaKind: plan.mediaKind, targetBookId: plan.joinBookId })
        if (!result) return 'failed'
        formats = { ebook: book.ebook, audiobook: book.audiobook, [plan.mediaKind]: submittedFormat(result, book[plan.mediaKind]) }
      } else {
        const result = await submitPair(candidate, { ...work, ebook: half('ebook'), audiobook: half('audiobook') })
        if (!result) return 'failed'
        formats = { ebook: submittedFormat(result.ebook, book.ebook), audiobook: submittedFormat(result.audiobook, book.audiobook) }
      }

      if (!isCurrentSession(current)) return 'skipped'
      rememberFormats(current, book.workKey, formats)
      void refreshSummary()
      return 'requested'
    } finally {
      current.pending.value = null
    }
  }

  async function requestBook(book: DiscoverItem) {
    const current = session.value
    if (!current || busy.value || !maySubmit(current)) return
    const plan = discoverRequestPlan(latestBook(current, book))
    if (plan.kind === 'none') return
    const kinds = plan.kind === 'single' ? (plan.joinBookId === null ? [plan.mediaKind] : []) : plan.actionable
    current.pending.value = book.workKey
    try {
      if (!(await prepareDestinations(current, kinds)) || !maySubmit(current)) return
      const result = await submitBook(current, latestBook(current, book))
      if (!isCurrentSession(current)) return
      if (result === 'requested') toast.success(t('recommendations.requestedBook', { title: book.title }))
      if (result === 'failed') toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
    } finally {
      current.pending.value = null
    }
  }

  function articleBookRequested(book: DiscoverArticleBook) {
    return articleRequests.value.has(articleRequestKey(book))
  }

  async function requestArticleBook(book: DiscoverArticleBook) {
    const current = session.value
    if (!current || busy.value || !maySubmit(current) || articleBookRequested(book)) return
    const key = articleRequestKey(book)
    current.pending.value = key
    try {
      if (!(await prepareDestinations(current, BOOK_REQUEST_MEDIA_KINDS)) || !maySubmit(current)) return
      const result = await submitPairFreeText(book, {
        ebook: { targetLibraryId: current.destinations.ebook?.libraryId, targetFolderId: current.destinations.ebook?.folderId },
        audiobook: { targetLibraryId: current.destinations.audiobook?.libraryId, targetFolderId: current.destinations.audiobook?.folderId },
      })
      if (!isCurrentSession(current)) return
      if (!result) {
        toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
        return
      }
      articleRequests.value = new Set([...articleRequests.value, key])
      void refreshSummary()
      toast.success(t('recommendations.requestedBook', { title: book.title }))
    } finally {
      current.pending.value = null
    }
  }

  async function requestAll(section: DiscoverSection) {
    const current = session.value
    if (!current || busy.value || !maySubmit(current)) return
    const books = requestableBooks(section)
    if (!books.length) return
    current.pending.value = books[0]!.workKey
    try {
      if (!(await prepareDestinations(current, BOOK_REQUEST_MEDIA_KINDS)) || !maySubmit(current)) return
      current.progress.value = { index: 1, total: books.length }
      let requested = 0
      let failed = 0
      let consecutiveFailures = 0
      let refusal: string | undefined
      for (const [index, book] of books.entries()) {
        if (!maySubmit(current) || consecutiveFailures >= 3) break
        const latest = latestBook(current, book)
        if (bookState(latest) !== 'available' || isDismissed(current.dismissals.value, book)) continue

        current.progress.value = { index: index + 1, total: books.length }
        const outcome = await submitBook(current, latest)
        if (outcome === 'requested') {
          requested += 1
          consecutiveFailures = 0
        } else if (outcome === 'failed') {
          failed += 1
          consecutiveFailures += 1
          refusal = submitFailureText(lastFailure.value, t) ?? refusal
        }
      }
      if (isCurrentSession(current)) {
        const description =
          consecutiveFailures < 3
            ? refusal
            : refusal
              ? t('recommendations.requestStoppedReason', { reason: refusal })
              : t('recommendations.requestStopped')
        toast(t('recommendations.requestSummary', { requested: formatNumber(requested), failed: formatNumber(failed) }), { description })
      }
    } finally {
      current.pending.value = null
      current.progress.value = null
    }
  }

  function saveDestinations(destinations: Parameters<typeof chooseDestinations>[1]) {
    if (session.value && enabled.value) chooseDestinations(session.value, destinations)
  }

  return {
    enabled,
    pending,
    busy,
    progress,
    requestBook,
    requestArticleBook,
    articleBookRequested,
    requestAll,
    prompt,
    saveDestinations,
    cancelDestinations,
  }
}
