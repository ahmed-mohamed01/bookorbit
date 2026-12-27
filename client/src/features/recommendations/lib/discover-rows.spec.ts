import { describe, expect, it } from 'vitest'
import { absent, pick } from '../__tests__/fixtures'
import { mixedRows, searchRows, type DiscoverFeedRow } from './discover-rows'

const row = (id: string, items = [pick(id)]): DiscoverFeedRow => ({ id, title: id, items, total: items.length })

describe('Discover feed rows', () => {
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
