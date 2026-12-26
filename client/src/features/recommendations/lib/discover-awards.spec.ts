import { describe, expect, it } from 'vitest'
import { pick } from '../__tests__/fixtures'
import {
  awardBookSlots,
  awardHeadingYear,
  awardIdFromParam,
  awardIndexAt,
  awardMentions,
  awardSlug,
  awardWindows,
  displayAwardYears,
  isDiscoverAwardId,
} from './discover-awards'

const years = Array.from({ length: 12 }, (_, index) => ({ year: 2026 - index, winners: index === 3 ? 0 : 1, nominees: 2 }))

describe('award archive layout and navigation', () => {
  it('searches measured year headings and plans only bounded contiguous windows near the final viewport', () => {
    expect(awardIndexAt(years.length, (index) => 100 + index * 200, 920)).toBe(4)
    expect(awardIndexAt(years.length, (index) => 100 + index * 200, 1310)).toBe(6)
    expect(awardWindows(years, years, 4, 6, (year) => year !== 2021)).toEqual([
      [2023, 2022],
      [2020, 2019],
    ])
    expect(awardWindows(years, years, 0, 7, () => true)).toEqual([[2026, 2025, 2024, 2023], [2022, 2021, 2020, 2019], [2018]])
  })

  it('lands on the query year, or the closest earlier displayed year if there is a gap', () => {
    expect(awardHeadingYear(years, '2021')).toBe(2021)
    expect(awardHeadingYear(years, '1900')).toBe(2015)
    expect(awardHeadingYear(years, ['2021'])).toBeUndefined()
    const winners = displayAwardYears({ id: 'hugo', title: 'Hugo Award', category: null, years }, true)
    expect(awardHeadingYear(winners, '2023')).toBe(2022)
    expect(awardWindows(years, winners, 2, 3, () => true)).toEqual([
      [2025, 2024],
      [2022, 2021],
    ])
  })

  it('reserves the same slots for tied winners and nominees before books arrive', () => {
    const summary = { year: 2025, winners: 2, nominees: 3 }
    const winners = ['A', 'B'].map((key) => pick(key, { reason: { kind: 'award', result: 'winner' } }))
    const nominees = ['C', 'D', 'E'].map((key) => pick(key, { reason: { kind: 'award', result: 'nominee' } }))
    expect(awardBookSlots(summary, [], false)).toEqual({ winners: [undefined, undefined], nominees: [undefined, undefined, undefined] })
    expect(awardBookSlots(summary, [...winners, ...nominees], false)).toEqual({ winners, nominees })
    expect(awardBookSlots(summary, [...winners, ...nominees], true)).toEqual({ winners, nominees: [] })
  })

  it('skips unknown awards and accepts older books without any mentions', () => {
    const { awards: _awards, ...legacyBook } = pick('A')
    const book = legacyBook as ReturnType<typeof pick>
    expect(awardMentions(book)).toEqual([])
    expect(isDiscoverAwardId('new-award')).toBe(false)
    expect(
      awardMentions({ ...book, awards: [{ awardId: 'new-award' as never, title: 'Unknown', year: 2026, category: null, result: 'winner' }] }),
    ).toEqual([])
  })

  it.each([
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
  ] as const)('opens the %s award by its address', (id) => {
    expect(isDiscoverAwardId(id)).toBe(true)
    expect(awardIdFromParam(awardSlug(id))).toBe(id)
  })
})
