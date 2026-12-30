import type { DiscoverAwardId, DiscoverBrowseHeader, DiscoverItem, DiscoverLatestCard, DiscoverLatestGroup } from '@bookorbit/types'
import type { LocationQuery } from 'vue-router'
import { isAwardWinner, isDiscoverAwardId } from './discover-awards'
import { ownedBookId } from './discover-books'

export const GROUPS = ['web', 'readers', 'critics', 'clubs', 'awards'] as const satisfies readonly DiscoverLatestGroup[]

/** Which kind of list, and which award, the address asks for. `pick` is how older links name an award. */
export function listFilter(query: LocationQuery): { group: DiscoverLatestGroup | 'all'; award: DiscoverAwardId | null } {
  const picked = isDiscoverAwardId(query.pick) ? query.pick : null
  return {
    group: GROUPS.find((value) => value === query.group) ?? (picked ? 'awards' : 'all'),
    award: isDiscoverAwardId(query.award) ? query.award : picked,
  }
}

export interface DiscoverFeedRow {
  id: string
  title: string
  items: DiscoverItem[]
  total: number
  articleTotal?: number
  personal?: boolean
  card?: DiscoverLatestCard
  header?: DiscoverBrowseHeader
  /** The year a list or award is for, which it is filed under. */
  year?: number | null
  matched?: number
  about?: string
  allowSavedPersonal?: boolean
  generatedAt?: string
  saveTarget?: Pick<DiscoverLatestCard, 'id' | 'title' | 'saved'>
}

function winnersFirst(items: DiscoverItem[]): DiscoverItem[] {
  return [...items].sort((a, b) => Number(isAwardWinner(b)) - Number(isAwardWinner(a)))
}

export function headerRow(header: DiscoverBrowseHeader, generatedAt?: string): DiscoverFeedRow {
  const items = header.kind === 'award' ? winnersFirst(header.items) : header.items
  const id =
    header.kind === 'award' && header.awardId && header.year
      ? `award:${header.awardId}:${header.year}`
      : header.kind === 'list' &&
          (header.source === 'collider' || /^(guardian|npr|hardcover|goodreads-choice):/.test(header.id)) &&
          header.id !== 'guardian:latest'
        ? `list:${header.id}`
        : null
  return {
    ...header,
    items,
    header,
    generatedAt,
    personal: header.source === 'for_you' || header.source === 'top_picks',
    ...(id ? { saveTarget: { id, title: header.title } } : {}),
  }
}

/** A list or award of one year has its place under that year, on whichever page the year falls. */
export function hasYear({ id }: DiscoverLatestCard): boolean {
  return /^award:[a-z_]+:\d{4}$|^list:(npr|goodreads-choice):\d{4}:/.test(id)
}

export interface DiscoverRowSection {
  name: DiscoverLatestGroup | number
  rows: DiscoverFeedRow[]
}

/** Current lists by kind, then the dated ones under a heading per year, both in the order given. */
export function listSections(current: DiscoverFeedRow[], catalogue: DiscoverFeedRow[]): DiscoverRowSection[] {
  const undated = catalogue.filter(({ year }) => !year)
  const kinds = GROUPS.map((name) => ({
    name,
    rows: [...current.filter(({ card }) => card?.group === name), ...(name === 'readers' ? undated : [])],
  }))
  const years: { name: number; rows: DiscoverFeedRow[] }[] = []
  for (const row of catalogue) {
    const { year } = row
    if (!year) continue
    const last = years.at(-1)
    if (last?.name === year) last.rows.push(row)
    else years.push({ name: year, rows: [row] })
  }
  return [...kinds, ...years].filter(({ rows }) => rows.length)
}

export function cardRow(card: DiscoverLatestCard, sortWinners = true): DiscoverFeedRow {
  const items = card.books ?? []
  const awards = sortWinners && card.source === 'award'
  const ordered = awards ? winnersFirst(items) : items
  return {
    id: card.id,
    title: card.title,
    items: ordered,
    total: card.total,
    ...(card.articleTotal !== undefined ? { articleTotal: card.articleTotal } : {}),
    card,
    matched: awards || card.kind === 'made' ? undefined : card.matched,
    personal: card.kind === 'made',
  }
}

export function mixedRows(personal: DiscoverFeedRow[], lists: DiscoverFeedRow[]): DiscoverFeedRow[] {
  const seeds = new Set(personal.map(({ id }) => `made:${id}`))
  // A list keeps the books the reader has read or owns, marked as such: finding liked books on it is the signal.
  const organic = lists.flatMap((row) => {
    if (seeds.has(row.id)) return []
    const matched = row.items.filter(({ tasteMatched }) => tasteMatched).length
    return [{ ...row, matched }]
  })
  // Made rows are the engine's own picks, meant to be new, so they leave out owned and read books.
  // The Lists feed's copy of a made row also carries the picks merged in from Reddit: add the ones this row lacks.
  const lifted = new Map(lists.filter(({ id }) => id.startsWith('made:')).map((row) => [row.id.slice('made:'.length), row.items]))
  const made = personal.flatMap((row) => {
    const extra = lifted.get(row.id)
    if (extra) {
      const have = new Set(row.items.map(({ workKey }) => workKey))
      const added = extra.filter((book) => !have.has(book.workKey) && ownedBookId(book) === null && !book.read)
      if (added.length) row = { ...row, items: [...row.items, ...added], total: row.total + added.length }
    }
    if (row.header?.kind !== 'highly_recommended') return [row]
    const items = row.items.filter((book) => ownedBookId(book) === null && !book.read)
    return items.length ? [{ ...row, items }] : []
  })
  return [...made.flatMap((row, index) => (organic[index] ? [row, organic[index]] : [row])), ...organic.slice(made.length)]
}

function fold(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
}

export function matchesBook(book: Pick<DiscoverItem, 'title' | 'authors'>, query: string) {
  const needle = fold(query)
  return fold(book.title).includes(needle) || book.authors.some((author) => fold(author).includes(needle))
}

export function searchRows(rows: DiscoverFeedRow[], query: string, searchLists: boolean): DiscoverFeedRow[] {
  const needle = fold(query.trim())
  if (!needle) return rows
  const matches = (text: string) => fold(text).includes(needle)
  return rows.flatMap((row) => {
    if (searchLists && (matches(row.title) || (row.card && matches(row.card.sourceName)))) return [row]
    const items = row.items.filter((book) => matchesBook(book, needle))
    return items.length
      ? [{ ...row, items, total: items.length, articleTotal: undefined, matched: items.filter(({ tasteMatched }) => tasteMatched).length }]
      : []
  })
}
