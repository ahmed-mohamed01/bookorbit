import { describe, expect, it } from 'vitest'
import { pick } from '../__tests__/fixtures'
import { awardLocation } from './discover-awards'
import { bookLink, feedView, linkLocation } from './discover-feed'

describe('Discover feed helpers', () => {
  it('keeps the tab in the view query', () => {
    expect(feedView({ view: 'saved' })).toBe('saved')
    expect(feedView({ view: 'lists' })).toBe('lists')
    expect(feedView({ view: 'legacy' })).toBe('for_you')
  })

  it('links the first award before a list, and skips a list the view does not offer', () => {
    const list = {
      kind: 'list',
      listTitle: 'NPR',
      year: 2020,
      result: null,
      otherListCount: 0,
      link: { kind: 'list', list: 'npr', key: 'npr:sff', year: 2020 },
    } as const
    expect(bookLink(pick('A', { signals: [list] }))).toEqual({ kind: 'list', list: 'npr', key: 'npr:sff', year: 2020 })
    expect(
      bookLink(pick('B', { signals: [list], awards: [{ awardId: 'nebula', title: 'Nebula', category: null, year: 2019, result: 'winner' }] })),
    ).toEqual({ kind: 'award', awardId: 'nebula', year: 2019 })
    expect(bookLink(pick('C', { signals: [{ ...list, link: { kind: 'list', list: 'future' as never, key: 'future', year: 1 } }] }))).toBeNull()
  })
})

describe('linkLocation', () => {
  it('opens an award year on the award page and a list on its own page', () => {
    expect(linkLocation({ kind: 'award', awardId: 'hugo', year: 2024 })).toEqual(awardLocation('hugo', 2024))
    expect(linkLocation({ kind: 'list', list: 'npr', key: 'npr:sff', year: 2024 })).toEqual({
      name: 'recommendations-header',
      params: { id: 'latest:list:npr:2024:sff' },
    })
    expect(linkLocation({ kind: 'list', list: 'goodreads_choice', key: 'goodreads_choice:fantasy', year: 2025 })).toMatchObject({
      params: { id: 'latest:list:goodreads-choice:2025:fantasy' },
    })
  })

  it('gives no link when the list cannot be resolved', () => {
    expect(linkLocation({ kind: 'list', list: 'guardian', key: 'guardian', year: 2024 })).toBeNull()
    expect(linkLocation({ kind: 'list', list: 'npr', key: 'npr:sff', year: null })).toBeNull()
  })
})
