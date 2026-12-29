import { describe, expect, it } from 'vitest'
import { isDaily, isHourInWindow, runWindow, startOf, weekdayOf, withStart } from '../run-window'

function hoursOf(cron: string, hours: number): number[] {
  const window = runWindow(cron, hours)!
  return Array.from({ length: 24 }, (_, hour) => hour).filter((hour) => isHourInWindow(window, hour))
}

describe('runWindow', () => {
  it('covers the hours after the start', () => {
    expect(hoursOf('0 2 * * *', 3)).toEqual([2, 3, 4])
  })

  it('runs past midnight', () => {
    expect(hoursOf('30 23 * * 0', 3)).toEqual([0, 1, 23])
  })

  it('covers the whole day at 24 hours', () => {
    expect(hoursOf('0 5 * * *', 24)).toHaveLength(24)
  })

  it.each([null, '', '*/5 * * * *', '0 1,4 * * *', '0 25 * * *', '0 2 * *'])('has no window for %s', (cron) => {
    expect(runWindow(cron, 8)).toBeNull()
  })

  it('has no window while the hours cannot be saved', () => {
    expect(runWindow('0 2 * * *', Number.NaN)).toBeNull()
    expect(runWindow('0 2 * * *', 25)).toBeNull()
  })
})

describe('schedule start and days', () => {
  it('moves the start and keeps the days', () => {
    expect(startOf('30 2 * * 1-5')).toEqual({ hour: 2, minute: 30 })
    expect(withStart('30 2 * * 1-5', { hour: 21, minute: 15 })).toBe('15 21 * * 1-5')
    expect(startOf('*/5 * * * *')).toBeNull()
  })

  it('tells daily, weekly and other schedules apart', () => {
    expect([isDaily('15 4 * * *'), weekdayOf('15 4 * * *')]).toEqual([true, null])
    expect([isDaily('0 2 * * 7'), weekdayOf('0 2 * * 7')]).toEqual([false, 0])
    expect([isDaily('0 2 * * 1-5'), weekdayOf('0 2 * * 1-5')]).toEqual([false, null])
    expect(weekdayOf('0 2 1 * 3')).toBeNull()
  })
})
