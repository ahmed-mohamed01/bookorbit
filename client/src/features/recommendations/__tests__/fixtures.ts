import type {
  DiscoverBrowseHeader,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverFormatState,
  DiscoverItem,
  RecommendationsResponse,
  DiscoverSection,
} from '@bookorbit/types'

export const absent: DiscoverFormatState = { ownedBookId: null, requestId: null, requestStatus: null }

export function pick(workKey: string, extra: Partial<DiscoverItem> = {}): DiscoverItem {
  return {
    workKey,
    title: workKey,
    subtitle: null,
    authors: [],
    seriesName: null,
    seriesIndex: null,
    coverUrl: null,
    year: null,
    description: null,
    audibleId: null,
    isbn13: null,
    language: null,
    reason: null,
    awards: [],
    ebook: absent,
    audiobook: absent,
    ...extra,
  }
}

export function shelf(
  id: string,
  items: DiscoverItem[],
  kind: DiscoverSection['kind'] = 'for_you',
  title = kind === 'for_you' ? 'For you' : id,
): DiscoverSection {
  return { id, items, kind, title }
}

export function response(sections: DiscoverSection[] = [], extra: Partial<RecommendationsResponse> = {}): RecommendationsResponse {
  return { generatedAt: null, personal: 'ready', restricted: false, sections, ...extra }
}

export const defaultBrowseSettings: DiscoverBrowseSettings = { sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null }
export const offered: DiscoverBrowseResponse['offered'] = {
  sources: ['for_you', 'top_picks', 'npr', 'goodreads', 'guardian', 'awards'],
  awards: ['hugo'],
}

export function browseAnswer(data: RecommendationsResponse, page = 1, settings = defaultBrowseSettings): DiscoverBrowseResponse {
  const headers = data.sections
    .filter(({ kind }) => ['list', 'award', 'for_you', 'because_you_read', 'more_like', 'lighter', 'series', 'coming_soon', 'genre'].includes(kind))
    .map((section): DiscoverBrowseHeader => ({
      ...section,
      source: section.kind === 'award' ? 'awards' : section.kind === 'list' ? 'npr' : 'for_you',
      year: section.kind === 'award' ? 2026 : null,
      total: section.items.length,
    }))
  const pinned = headers.filter(({ source }) => source === 'for_you')
  const curated = headers.filter(({ source }) => source !== 'for_you')
  return { ...data, page, pageCount: 3, headerCount: curated.length, pinned, headers: curated, settings, offered }
}
