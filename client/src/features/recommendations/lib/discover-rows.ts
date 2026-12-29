import type { DiscoverBrowseHeader, DiscoverItem, DiscoverLatestCard, DiscoverLatestGroup } from '@bookorbit/types'
import { isAwardWinner } from './discover-awards'
import { ownedBookId } from './discover-books'

export const GROUPS = ['web', 'readers', 'critics', 'clubs', 'awards'] as const satisfies readonly DiscoverLatestGroup[]

export interface DiscoverFeedRow {
  id: string
  title: string
  items: DiscoverItem[]
  total: number
  articleTotal?: number
  personal?: boolean
  card?: DiscoverLatestCard
  header?: DiscoverBrowseHeader
  matched?: number
  about?: string
  allowSavedPersonal?: boolean
  generatedAt?: string
  saveTarget?: Pick<DiscoverLatestCard, 'id' | 'title' | 'saved'>
}

export function headerRow(header: DiscoverBrowseHeader, generatedAt?: string): DiscoverFeedRow {
  const items = header.kind === 'award' ? [...header.items].sort((a, b) => Number(isAwardWinner(b)) - Number(isAwardWinner(a))) : header.items
  const id =
    header.kind === 'award' && header.awardId && header.year
      ? `award:${header.awardId}:${header.year}`
      : header.kind === 'list' && /^(guardian|npr|hardcover|goodreads-choice):/.test(header.id) && header.id !== 'guardian:latest'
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

export function cardRow(card: DiscoverLatestCard, winnersFirst = true): DiscoverFeedRow {
  const items = card.books ?? []
  const awards = winnersFirst && card.source === 'award'
  const ordered = awards ? [...items].sort((a, b) => Number(isAwardWinner(b)) - Number(isAwardWinner(a))) : items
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
