import { describe, expect, it } from 'vitest'
import { storyGuideBuildStatsView, storyGuideBuildTime } from './story-guide-build-stats'

describe('storyGuideBuildTime', () => {
  it.each([
    [0, '<1 min'],
    [59, '<1 min'],
    [60, '1 min'],
    [2640, '44 min'],
    [3570, '1 h'],
    [3900, '1 h 5 min'],
    [7260, '2 h 1 min'],
  ])('formats %i seconds as %s', (seconds, label) => {
    expect(storyGuideBuildTime(seconds)).toBe(label)
  })
})

describe('storyGuideBuildStatsView', () => {
  it('keeps a null cost out and marks only the time estimated', () => {
    expect(storyGuideBuildStatsView({ seconds: 30, estimated: true, cost: null })).toEqual({
      time: '~<1 min',
      timeNote: 'Some steps were reused from an earlier build, so part of this time is estimated.',
      cost: null,
    })
    expect(storyGuideBuildStatsView({ seconds: 2640, estimated: false, cost: 0.104 })).toEqual({ time: '44 min', timeNote: null, cost: '$0.10' })
  })
})
