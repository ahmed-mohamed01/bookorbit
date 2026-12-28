import { describe, expect, it } from 'vitest'
import { absent, pick } from '../__tests__/fixtures'
import { hasYear, listFilter, listSections, mixedRows, searchRows, type DiscoverFeedRow } from './discover-rows'

const row = (id: string, items = [pick(id)]): DiscoverFeedRow => ({ id, title: id, items, total: items.length })

describe('Discover feed rows', () => {
  it('files dated lists and awards together under their year, after the current lists', () => {
    const dated = (id: string, year: number | null) => ({ ...row(id), year })
    const web = { ...row('web'), card: { group: 'web' } as DiscoverFeedRow['card'] }
    const sections = listSections([web], [dated('trending', null), dated('npr 2026', 2026), dated('hugo 2026', 2026), dated('npr 2020', 2020)])
    expect(sections.map(({ name, rows }) => [name, rows.map(({ id }) => id)])).toEqual([
      ['web', ['web']],
      ['readers', ['trending']],
      [2026, ['npr 2026', 'hugo 2026']],
      [2020, ['npr 2020']],
    ])
  })

  it.each([
    ['list:npr:2026:sff', true],
    ['list:goodreads-choice:2024:fantasy', true],
    ['award:locus_sf:2020', true],
    ['list:hardcover:trending', false],
    ['list:guardian:books/2026/dec/05/roundup', false],
  ])('knows whether %s belongs to one year', (id, expected) => {
    expect(hasYear({ id } as NonNullable<DiscoverFeedRow['card']>)).toBe(expected)
  })

  it('reads the list filter from the address, older award links included', () => {
    expect(listFilter({})).toEqual({ group: 'all', award: null })
    expect(listFilter({ group: 'critics' })).toEqual({ group: 'critics', award: null })
    expect(listFilter({ pick: 'hugo' })).toEqual({ group: 'awards', award: 'hugo' })
    expect(listFilter({ group: 'nonsense', award: 'nonsense' })).toEqual({ group: 'all', award: null })
  })

  it('alternates lists and personal rows in their supplied order, keeps owned books on lists and drops duplicate seeds', () => {
    const owned = pick('Owned', { ebook: { ...absent, ownedBookId: 5 } })
    const first = { ...row('critics', [owned, pick('Match', { tasteMatched: true }), pick('Rest')]), matched: 2 }
    const second = row('web', [pick('Web 1'), pick('Web 2')])
    const rows = mixedRows([row('seed'), row('genre')], [row('made:seed'), first, second])
    expect(rows.map(({ id }) => id)).toEqual(['seed', 'critics', 'genre', 'web'])
    expect(rows[1]?.items.map(({ title }) => title)).toEqual(['Owned', 'Match', 'Rest'])
    expect(rows[1]?.matched).toBe(1)
  })

  it('shows a list whose preview books are all owned, each one marked', () => {
    const items = Array.from({ length: 20 }, (_, index) => pick(`Owned ${index}`, { ebook: { ...absent, ownedBookId: index + 1 } }))
    const [list] = mixedRows([], [{ ...row('all-owned', items), total: 20 }])
    expect(list?.items).toHaveLength(20)
  })

  it('adds the Reddit picks the Lists copy of a made row carries, leaving out owned and read books', () => {
    const owned = pick('Owned', { ebook: { ...absent, ownedBookId: 5 } })
    const made = row('made:more_like:x', [pick('Base'), pick('Reddit pick'), owned, pick('Read', { read: true })])
    const [first] = mixedRows([row('more_like:x', [pick('Base')])], [made])
    expect(first?.items.map(({ title }) => title)).toEqual(['Base', 'Reddit pick'])
    expect(first?.total).toBe(2)
  })

  it('keeps a partially previewed list and counts the visible match flag', () => {
    const owned = pick('Owned', { ebook: { ...absent, ownedBookId: 5 } })
    const partial = { ...row('long', [owned]), total: 24 }
    const filtered = row('filtered', [pick('Rest'), pick('Match', { tasteMatched: true })])
    expect(mixedRows([], [partial, filtered])).toMatchObject([
      { id: 'long', items: [owned], total: 24, matched: 0 },
      { id: 'filtered', matched: 1 },
    ])
  })

  it('matches list titles only where list search is enabled', () => {
    const list = row('Fantasy editorial', [pick('War and Peace', { authors: ['Leo Tolstoy'] }), pick('Dune')])
    expect(searchRows([list], 'Fantasy', true)).toEqual([list])
    expect(searchRows([list], 'Fantasy', false)).toEqual([])
    expect(searchRows([list], 'tolstoy', false)[0]?.items.map(({ title }) => title)).toEqual(['War and Peace'])
  })
})
