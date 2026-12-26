import type { DiscoverAward, DiscoverAwardId, DiscoverAwardMention, DiscoverAwardYearSummary, DiscoverItem } from '@bookorbit/types'

const awardIds: ReadonlySet<string> = new Set<DiscoverAwardId>([
  'hugo',
  'nebula',
  'clarke',
  'world_fantasy',
  'booker',
  'womens_prize',
  'locus_sf',
  'locus_fantasy',
  'national_book',
  'pulitzer',
  'edgar',
  'stoker',
  'bsfa',
  'rita',
  'audie_year',
  'audie_fiction',
  'audie_fantasy',
  'audie_sf',
  'audie_mystery',
  'audie_thriller',
  'audie_romance',
  'audie_history',
])

export function isDiscoverAwardId(value: unknown): value is DiscoverAwardId {
  return typeof value === 'string' && awardIds.has(value)
}

/** Readable addresses, such as /discover/awards/arthur-c-clarke-award. Old ids still open and are swapped for these. */
const awardSlugs: Readonly<Record<DiscoverAwardId, string>> = {
  hugo: 'hugo-award',
  nebula: 'nebula-award',
  clarke: 'arthur-c-clarke-award',
  world_fantasy: 'world-fantasy-award',
  booker: 'booker-prize',
  womens_prize: 'womens-prize',
  locus_sf: 'locus-award-science-fiction',
  locus_fantasy: 'locus-award-fantasy',
  national_book: 'national-book-award',
  pulitzer: 'pulitzer-prize',
  edgar: 'edgar-award',
  stoker: 'bram-stoker-award',
  bsfa: 'bsfa-award',
  rita: 'rita-award',
  audie_year: 'audie-award-audiobook-of-the-year',
  audie_fiction: 'audie-award-fiction',
  audie_fantasy: 'audie-award-fantasy',
  audie_sf: 'audie-award-science-fiction',
  audie_mystery: 'audie-award-mystery',
  audie_thriller: 'audie-award-thriller-or-suspense',
  audie_romance: 'audie-award-romance',
  audie_history: 'audie-award-history-or-biography',
}

export function awardSlug(awardId: DiscoverAwardId): string {
  return awardSlugs[awardId]
}

/** The award a route parameter names, by its address or its id. */
export function awardIdFromParam(value: unknown): DiscoverAwardId | null {
  if (isDiscoverAwardId(value)) return value
  const match = Object.entries(awardSlugs).find(([, slug]) => slug === value)
  return match ? (match[0] as DiscoverAwardId) : null
}

export function awardLocation(awardId: DiscoverAwardId, year?: number) {
  return { name: 'recommendations-award', params: { awardId: awardSlug(awardId) }, query: year === undefined ? {} : { year: String(year) } }
}

/** Where a browse header's whole list is: its year in the award archive, or its own list page. */
export function headerLocation({ id, awardId, year }: { id: string; awardId?: DiscoverAwardId; year?: number | null }) {
  const award = awardId ?? shelfAwardId(id)
  return award ? awardLocation(award, year ?? undefined) : `/discover/list/${encodeURIComponent(id)}`
}

export function shelfAwardId(sectionId: string): DiscoverAwardId | null {
  const id = sectionId.startsWith('award:') ? sectionId.slice(6) : null
  return isDiscoverAwardId(id) ? id : null
}

export function awardMentions(book: DiscoverItem): DiscoverAwardMention[] {
  return (book.awards ?? []).filter(({ awardId }) => isDiscoverAwardId(awardId))
}

export function awardHeadingYear(years: readonly DiscoverAwardYearSummary[], query: unknown): number | undefined {
  const requested = typeof query === 'string' && /^\d{4}$/.test(query) ? Number(query) : null
  if (requested === null) return undefined
  return (years.find(({ year }) => year <= requested) ?? years.at(-1))?.year
}

export function displayAwardYears(award: DiscoverAward | null, winnersOnly: boolean): DiscoverAwardYearSummary[] {
  return award?.years.filter(({ winners }) => !winnersOnly || winners > 0) ?? []
}

export function isAwardWinner(book: DiscoverItem): boolean {
  return book.reason?.kind === 'award' && book.reason.result === 'winner'
}

export function awardBookSlots(summary: DiscoverAwardYearSummary, books: readonly DiscoverItem[], winnersOnly: boolean) {
  const winners = books.filter(isAwardWinner)
  const nominees = books.filter((book) => !isAwardWinner(book))
  return {
    winners: Array.from({ length: summary.winners }, (_, index) => winners[index]),
    nominees: Array.from({ length: winnersOnly ? 0 : summary.nominees }, (_, index) => nominees[index]),
  }
}

const WINDOW_SIZE = 4

/** Find the year at or immediately above a viewport edge without measuring the entire archive. */
export function awardIndexAt(count: number, topAt: (index: number) => number, edge: number): number {
  let low = 0
  let high = count
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (topAt(middle) <= edge) low = middle + 1
    else high = middle
  }
  return Math.max(0, low - 1)
}

/** A gap splits a window because the endpoint counts entries, including years we already have. */
export function awardWindows(
  years: readonly DiscoverAwardYearSummary[],
  visible: readonly DiscoverAwardYearSummary[],
  first: number,
  last: number,
  needs: (year: number) => boolean,
): number[][] {
  const nearby = new Set(visible.slice(Math.max(0, first - 1), last + 2).map(({ year }) => year))
  const windows: number[][] = []
  let window: number[] | undefined
  for (const { year } of years) {
    if (!nearby.has(year) || !needs(year)) {
      window = undefined
      continue
    }
    if (!window || window.length === WINDOW_SIZE) {
      window = []
      windows.push(window)
    }
    window.push(year)
  }
  return windows
}
