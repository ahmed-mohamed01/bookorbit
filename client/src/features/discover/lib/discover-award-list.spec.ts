import { describe, expect, it } from 'vitest'
import type { DiscoverAwardMention } from '@bookorbit/types'
import { awardTally, briefAwardName, sortAwardMentions } from './discover-award-list'

function mention(year: number, result: DiscoverAwardMention['result'], awardId: DiscoverAwardMention['awardId'] = 'hugo'): DiscoverAwardMention {
  return { awardId, title: awardId, category: null, year, result }
}

describe('sortAwardMentions', () => {
  it('puts wins first, then the newest year', () => {
    const sorted = sortAwardMentions([mention(2019, 'nominee'), mention(2018, 'winner'), mention(2024, 'nominee'), mention(2023, 'winner')])
    expect(sorted.map(({ year, result }) => `${year} ${result}`)).toEqual(['2023 winner', '2018 winner', '2024 nominee', '2019 nominee'])
  })

  it('keeps the server order for ties and does not change its input', () => {
    const input = [mention(2024, 'nominee', 'hugo'), mention(2024, 'nominee', 'nebula')]
    expect(sortAwardMentions(input).map(({ awardId }) => awardId)).toEqual(['hugo', 'nebula'])
    expect(input.map(({ awardId }) => awardId)).toEqual(['hugo', 'nebula'])
  })
})

describe('awardTally', () => {
  it('counts wins and nominations', () => {
    expect(awardTally([mention(2024, 'winner'), mention(2023, 'winner'), mention(2022, 'nominee')])).toEqual({ wins: 2, nominations: 1 })
    expect(awardTally([])).toEqual({ wins: 0, nominations: 0 })
  })
})

describe('briefAwardName', () => {
  it.each([
    ['Hugo Award', 'Hugo'],
    ['Locus Award: Science Fiction', 'Locus'],
    ['Booker Prize', 'Booker'],
    ["Women's Prize for Fiction", "Women's Prize"],
    ['Arthur C. Clarke Award', 'Arthur C. Clarke'],
  ])('shortens %s to %s', (title, name) => {
    expect(briefAwardName(title)).toBe(name)
  })
})
