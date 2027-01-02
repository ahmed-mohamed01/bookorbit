import type {
  DiscoverAwardId,
  DiscoverAwardsResponse,
  DiscoverAwardYearsResponse,
  DiscoverBrowseGroup,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverBrowseSort,
  DiscoverDismissalsResponse,
  DiscoverHeaderPage,
  DiscoverItem,
  DiscoverLatestCardPage,
  DiscoverLatestResponse,
  DiscoverOpinionsResponse,
  DiscoverSavedResponse,
  DiscoveryMute,
} from '@bookorbit/types'
import { api } from '@/lib/api'

const endpoint = '/api/v1/recommendations'

interface DiscoverHeaderQuery {
  page?: number
  q?: string
}

interface DiscoverBrowseQuery extends DiscoverHeaderQuery {
  sort?: DiscoverBrowseSort
  library?: number
  fullPersonal?: boolean
  byYear?: boolean
  group?: DiscoverBrowseGroup
  award?: DiscoverAwardId
}

function discoverPagingParams({ page, q }: DiscoverHeaderQuery) {
  const params = new URLSearchParams()
  if (page !== undefined) params.set('page', String(page))
  if (q) params.set('q', q)
  return params
}

export async function fetchDiscoverBrowse({
  sort,
  library,
  fullPersonal,
  byYear,
  group,
  award,
  ...query
}: DiscoverBrowseQuery): Promise<DiscoverBrowseResponse> {
  const params = discoverPagingParams(query)
  params.set('collider', '1')
  if (fullPersonal) params.set('fullPersonal', '1')
  if (byYear) params.set('byYear', '1')
  if (group) params.set('group', group)
  if (award) params.set('award', award)
  if (sort !== undefined) params.set('sort', sort)
  if (library !== undefined) params.set('library', String(library))
  const response = await api(`${endpoint}/browse?${params}`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverHeader(id: string, query: DiscoverHeaderQuery): Promise<DiscoverHeaderPage | null> {
  const params = discoverPagingParams(query)
  const response = await api(`${endpoint}/browse/headers/${encodeURIComponent(id)}?${params}`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverSettings(): Promise<DiscoverBrowseSettings> {
  const response = await api(`${endpoint}/settings`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function saveDiscoverSettings(settings: DiscoverBrowseSettings): Promise<DiscoverBrowseSettings> {
  const response = await api(`${endpoint}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  })
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverLatest(): Promise<DiscoverLatestResponse> {
  const response = await api(`${endpoint}/latest?books=1`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverLatestCard(id: string, page: number, signal?: AbortSignal): Promise<DiscoverLatestCardPage | null> {
  const query = new URLSearchParams({ page: String(page) })
  const url = `${endpoint}/latest/cards/${encodeURIComponent(id)}?${query}`
  const response = signal ? await api(url, { signal }) : await api(url)
  if (response.status === 404) return null
  if (!response.ok) throw new Error()
  return response.json()
}

export async function markDiscoverLatestOpened(id: string): Promise<void> {
  const response = await api(`${endpoint}/latest/cards/${encodeURIComponent(id)}/opened`, { method: 'POST' })
  if (!response.ok) throw new Error()
}

export async function fetchDiscoverAwards(): Promise<DiscoverAwardsResponse> {
  const response = await api(`${endpoint}/awards`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverAwardYears(id: DiscoverAwardId, from: number, limit: number): Promise<DiscoverAwardYearsResponse> {
  const query = new URLSearchParams({ from: String(from), limit: String(limit) })
  const response = await api(`${endpoint}/awards/${id}/years?${query}`)
  if (!response.ok) throw new Error()
  return response.json()
}

// skipSummary asks for the sources only: the server sends a saved summary or "deferred", never writes one.
export async function fetchDiscoverOpinions(
  book: DiscoverItem,
  { skipSummary = false, recheck }: { skipSummary?: boolean; recheck?: 'critics' } = {},
): Promise<DiscoverOpinionsResponse | null> {
  const { title, authors, audibleId } = book
  const query = new URLSearchParams({ title, author: authors[0] ?? '' })
  if (audibleId) query.set('audibleId', audibleId)
  if (skipSummary) query.set('summary', 'skip')
  if (recheck) query.set('recheck', recheck)
  const response = await api(`${endpoint}/opinions?${query}`)
  // An earlier server refuses the unknown flag: ask once more the old way.
  if (recheck && response.status === 400) return null
  if (skipSummary && response.status === 400) return fetchDiscoverOpinions(book)
  // Only a missing route (an older server) is a lasting "nothing"; any other failure may pass.
  if (response.status === 404) return null
  if (!response.ok) throw new Error()
  return response.json()
}

function readerWork({ title, authors, seriesName, coverUrl, audibleId }: DiscoverItem) {
  return {
    title,
    authors,
    seriesName: seriesName ?? undefined,
    coverUrl: coverUrl && coverUrl.length <= 2048 && /^(?:https?:\/\/|\/api\/v1\/)/i.test(coverUrl) ? coverUrl : undefined,
    audibleId: audibleId && /^[A-Z0-9]{10}$/.test(audibleId) ? audibleId : undefined,
  }
}

export async function dismissDiscoverBook(book: DiscoverItem): Promise<string> {
  const response = await api(`${endpoint}/dismissals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(readerWork(book)),
  })
  if (!response.ok) throw new Error()
  const { workKey } = (await response.json()) as { workKey: string }
  return workKey
}

/** "More like this": the server keys the like from the title and authors, as it does a dismissal. */
export async function likeDiscoverBook({ title, authors, seriesName, audibleId }: DiscoverItem): Promise<void> {
  const response = await api(`${endpoint}/likes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, authors, ...(seriesName ? { seriesName } : {}), ...(audibleId ? { audibleId } : {}) }),
  })
  if (!response.ok) throw new Error()
}

export async function unlikeDiscoverBook(workKey: string): Promise<void> {
  if (!/^[a-f0-9]{32}$/i.test(workKey)) throw new Error()
  const response = await api(`${endpoint}/likes/${workKey}`, { method: 'DELETE' })
  if (!response.ok) throw new Error()
}

export async function skipDiscoverRating(bookId: number): Promise<void> {
  const response = await api(`${endpoint}/rate-skips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookId }),
  })
  if (!response.ok) throw new Error()
}

export async function undoDiscoverDismissal(workKey: string): Promise<void> {
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/i.test(workKey)) throw new Error()
  const response = await api(`${endpoint}/dismissals/${workKey}`, { method: 'DELETE' })
  if (!response.ok) throw new Error()
}

export async function fetchDiscoverSaved(page: number, books = true): Promise<DiscoverSavedResponse> {
  const response = await api(`${endpoint}/saved?${books ? 'books=1&' : ''}${discoverPagingParams({ page })}`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function saveDiscoverBook(book: DiscoverItem): Promise<string> {
  const response = await api(`${endpoint}/saved/books`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...readerWork(book), seriesIndex: book.seriesIndex ?? undefined }),
  })
  if (!response.ok) throw new Error()
  const { workKey } = (await response.json()) as { workKey: string }
  return workKey
}

export async function unsaveDiscoverBook(workKey: string): Promise<void> {
  const response = await api(`${endpoint}/saved/books/${encodeURIComponent(workKey)}`, { method: 'DELETE' })
  if (!response.ok) throw new Error()
}

export async function setDiscoverListSaved(cardId: string, saved: boolean): Promise<void> {
  const response = await api(`${endpoint}/saved/lists/${encodeURIComponent(cardId)}`, { method: saved ? 'PUT' : 'DELETE' })
  if (!response.ok) throw new Error()
}

export async function fetchDiscoverDismissals(page: number): Promise<DiscoverDismissalsResponse> {
  const response = await api(`${endpoint}/dismissals?${discoverPagingParams({ page })}`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function fetchDiscoverMutes(): Promise<DiscoveryMute[]> {
  const response = await api(`${endpoint}/mutes`)
  if (!response.ok) throw new Error()
  return response.json()
}

export async function deleteDiscoverMute({ kind, name }: DiscoveryMute): Promise<void> {
  const query = new URLSearchParams({ kind, name })
  const response = await api(`${endpoint}/mutes?${query}`, { method: 'DELETE' })
  if (!response.ok) throw new Error()
}
