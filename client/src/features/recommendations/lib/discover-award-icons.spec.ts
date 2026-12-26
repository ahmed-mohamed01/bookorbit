import { describe, expect, it } from 'vitest'
import { Award, Trophy } from '@lucide/vue'
import type { DiscoverAwardId } from '@bookorbit/types'
import { awardIcon } from './discover-award-icons'

describe('awardIcon', () => {
  it('shares one drawing across the categories of an award', () => {
    expect(awardIcon('audie_romance')).toBe(awardIcon('audie_year'))
    expect(awardIcon('locus_sf')).toBe(awardIcon('locus_fantasy'))
    expect(awardIcon('hugo')).not.toBe(awardIcon('nebula'))
  })

  it('falls back to a trophy for a win and a ribbon for a nomination', () => {
    const unknown = 'new_award' as DiscoverAwardId
    expect(awardIcon(null)).toBe(Trophy)
    expect(awardIcon(unknown)).toBe(Trophy)
    expect(awardIcon(unknown, 'nominee')).toBe(Award)
  })
})
