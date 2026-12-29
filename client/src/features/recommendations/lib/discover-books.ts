import {
  isSettledBookRequestStatus,
  type DiscoverBrowseHeader,
  type DiscoverBrowseResponse,
  type DiscoverFormatState,
  type DiscoverItem,
  type RecommendationsResponse,
  type DiscoverSection,
} from '@bookorbit/types'

export type DiscoverBookState = 'owned' | 'requested' | 'available'
export type DiscoverFormats = Pick<DiscoverItem, 'ebook' | 'audiobook'>

export function ownedBookId(book: DiscoverFormats): number | null {
  return book.ebook.ownedBookId ?? book.audiobook.ownedBookId
}

export function formatState(format: DiscoverFormatState): DiscoverBookState {
  if (format.ownedBookId !== null) return 'owned'
  return activeRequestId(format) !== null ? 'requested' : 'available'
}

export function activeRequestId(format: DiscoverFormatState): number | null {
  return format.requestStatus && isSettledBookRequestStatus(format.requestStatus) ? null : format.requestId
}

export function bookState(book: DiscoverFormats): DiscoverBookState {
  if (ownedBookId(book) !== null) return 'owned'
  return formatState(book.ebook) === 'requested' && formatState(book.audiobook) === 'requested' ? 'requested' : 'available'
}

export function requestableBooks(section: DiscoverSection): DiscoverItem[] {
  return section.items.filter((book) => bookState(book) === 'available')
}

export function isPersonalSection(kind: DiscoverSection['kind']): boolean {
  return (
    kind === 'for_you' ||
    kind === 'because_you_read' ||
    kind === 'more_like' ||
    kind === 'lighter' ||
    kind === 'series' ||
    kind === 'genre' ||
    kind === 'coming_soon'
  )
}

export function usesSquareCover(kind: DiscoverSection['kind']): boolean {
  // Picks and list books are matched on Audible, whose art is square; award books come from Apple Books.
  return kind !== 'award'
}

export function httpsUrl(value: string | null | undefined): URL | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function httpsCoverUrl(value: string | null, resizeApple = false): string | null {
  const url = httpsUrl(value)
  if (!url || !resizeApple || (url.hostname !== 'mzstatic.com' && !url.hostname.endsWith('.mzstatic.com'))) return url ? value : null
  const path = url.pathname.replace(/\/\d+x\d+bb\.(\w+)$/, '/400x600bb.$1')
  if (path === url.pathname) return value
  url.pathname = path
  return url.href
}

function combineFormat(first: DiscoverFormatState, second: DiscoverFormatState): DiscoverFormatState {
  const request = activeRequestId(first) !== null || activeRequestId(second) === null ? first : second
  return {
    ownedBookId: first.ownedBookId ?? second.ownedBookId,
    requestId: request.requestId,
    requestStatus: request.requestStatus,
  }
}

export function sharedFormats(sections: readonly { items: readonly DiscoverItem[] }[]): Map<string, DiscoverFormats> {
  const formats = new Map<string, DiscoverFormats>()
  for (const { items } of sections) {
    for (const item of items) {
      const first = formats.get(item.workKey)
      formats.set(
        item.workKey,
        first ? { ebook: combineFormat(first.ebook, item.ebook), audiobook: combineFormat(first.audiobook, item.audiobook) } : item,
      )
    }
  }
  return formats
}

export function refreshVisibleAnswer(current: DiscoverBrowseResponse, answer: DiscoverBrowseResponse): DiscoverBrowseResponse {
  if (current.restricted !== answer.restricted) return answer

  const fresh = [...answer.pinned, ...answer.headers, ...(answer.everyone ? [answer.everyone] : [])]
  const formats = sharedFormats(fresh)
  const read = new Set(fresh.flatMap(({ items }) => items.filter((item) => item.read).map(({ workKey }) => workKey)))
  const allowedSections = new Map(fresh.map((section) => [section.id, section]))
  const allowedRateIds = new Set(answer.rateNext?.map(({ bookId }) => bookId))

  function updateHeaders(headers: DiscoverBrowseHeader[]) {
    return headers.flatMap((header) => {
      if (header.source === 'for_you' && answer.personal !== 'ready') return []
      const allowed = allowedSections.get(header.id)
      if (answer.restricted && allowed?.kind !== header.kind) return []
      const freshItems = new Map(allowed?.items.map((item) => [item.workKey, item]))
      const items = header.items.flatMap((item) => {
        const freshItem = freshItems.get(item.workKey)
        if (answer.restricted && !freshItem) return []
        const state = formats.get(item.workKey)
        if (!state && !item.tierReason) return [item]
        const next = { ...item, ebook: state?.ebook ?? item.ebook, audiobook: state?.audiobook ?? item.audiobook }
        if (freshItem?.tierReason) next.tierReason = freshItem.tierReason
        else delete next.tierReason
        if (!state) return [next]
        if (read.has(item.workKey)) next.read = true
        else delete next.read
        if (answer.restricted && freshItem) {
          next.reason = freshItem.reason
          if (item.signals || freshItem.signals) next.signals = freshItem.signals ?? []
        }
        return [next]
      })
      return [{ ...header, items }]
    })
  }

  let pinned = updateHeaders(current.pinned)
  if (current.personal === 'building' && answer.personal === 'ready') {
    pinned = [...pinned.filter(({ source }) => source !== 'for_you'), ...answer.pinned.filter(({ source }) => source === 'for_you')]
  }
  const releaseIndex = answer.pinned.findIndex(({ kind }) => kind === 'coming_soon')
  pinned = pinned.filter(({ kind }) => kind !== 'coming_soon')
  if (releaseIndex >= 0) pinned.splice(releaseIndex, 0, answer.pinned[releaseIndex]!)

  return {
    ...current,
    personal: answer.personal,
    pinned,
    headers: updateHeaders(current.headers),
    ...(answer.everyone ? { everyone: answer.everyone } : {}),
    today: answer.today,
    ...(answer.restricted ? { learned: answer.learned, rateNext: current.rateNext?.filter(({ bookId }) => allowedRateIds.has(bookId)) } : {}),
  }
}

export function restoreBooks<T extends RecommendationsResponse>(current: T, previous: T, matches: (book: DiscoverItem) => boolean): T {
  if (current.restricted || current.personal !== 'ready') return current

  const sections = [...current.sections]
  for (const [sectionIndex, section] of previous.sections.entries()) {
    if (!isPersonalSection(section.kind)) continue
    const restored = section.items.filter(matches)
    if (!restored.length) continue
    const currentIndex = sections.findIndex(({ id }) => id === section.id)
    const target = sections[currentIndex]
    if (!target) {
      sections.splice(sectionIndex, 0, { ...section, items: restored })
      continue
    }

    const items = [...target.items]
    for (const book of restored) {
      if (items.some(({ workKey }) => workKey === book.workKey)) continue
      const index = section.items.indexOf(book)
      const nextKeys = new Set(section.items.slice(index + 1).map((item) => item.workKey))
      const before = items.findIndex((item) => nextKeys.has(item.workKey))
      items.splice(before === -1 ? Math.min(index, items.length) : before, 0, book)
    }
    sections[currentIndex] = { ...target, items }
  }
  return { ...current, sections }
}
