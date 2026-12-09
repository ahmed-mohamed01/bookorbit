import { describe, expect, it } from 'vitest'
import type { MonitoredDatePrecision, MonitoredFormatRelease, MonitoredReleasePattern } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { otherFormatListedDate, releasePatternCopy, releasePatternIcon, type ReleasePatternCopyDeps } from './release-pattern-copy'
import { workFixture } from '../testing/work-fixture'

const DAY = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

const deps: ReleasePatternCopyDeps = {
  t: (key, params) => (params ? i18n.global.t(key, params) : i18n.global.t(key)),
  dateLabel: (value: string | null, precision: MonitoredDatePrecision | null) => {
    if (!value) return null
    const date = new Date(`${value.length === 7 ? `${value}-01` : value.slice(0, 10)}T00:00:00Z`)
    return precision === 'month' ? MONTH.format(date) : DAY.format(date)
  },
  relative: (iso: string) => (Date.parse(iso) > Date.parse('2026-12-09T12:00:00Z') ? 'in 3 hours' : '2 hours ago'),
  todayIso: '2026-12-09',
  nowMs: Date.parse('2026-12-09T12:00:00Z'),
}

function pattern(overrides: Partial<MonitoredReleasePattern> = {}): MonitoredReleasePattern {
  return {
    class: 'same_day',
    basis: 'series',
    sample: 6,
    share: 5,
    expectedDate: '2026-12-08',
    expectedPrecision: 'day',
    expectedFrom: null,
    expectedTo: null,
    ...overrides,
  }
}

function release(overrides: Partial<MonitoredFormatRelease> = {}): MonitoredFormatRelease {
  return {
    status: 'unlisted',
    releaseDate: null,
    precision: null,
    source: 'hardcover_edition',
    checkedAt: '2026-12-08T12:00:00Z',
    dateChangedAt: null,
    previousReleaseDate: null,
    previousPrecision: null,
    suggested: null,
    pattern: pattern(),
    ...overrides,
  }
}

describe('releasePatternCopy', () => {
  it('states a same-day series guess with its share of the sample and when it was last checked', () => {
    const copy = releasePatternCopy(release(), 'ebook', false, { ...deps, todayIso: '2026-12-08' })
    expect(copy).toEqual({
      icon: 'calendar',
      expectedLabel: '~Dec 8, 2026',
      summary: 'Ebook expected around Dec 8, 2026. This series usually releases both formats together (5 of 6 books).',
      checked: 'Not listed yet, last checked 2 hours ago.',
      nextCheck: null,
    })
  })

  it('shows an ebook-first month guess as a month with its window', () => {
    const copy = releasePatternCopy(
      release({
        pattern: pattern({
          class: 'ebook_first',
          sample: 5,
          share: 5,
          expectedDate: '2027-03-23',
          expectedPrecision: 'month',
          expectedFrom: '2027-03-09',
          expectedTo: '2027-07-21',
        }),
      }),
      'audiobook',
      false,
      deps,
    )
    expect(copy?.icon).toBe('hourglass')
    expect(copy?.expectedLabel).toBe('~Mar 2027')
    expect(copy?.summary).toBe(
      'Audiobook expected around Mar 2027 (Mar 2027 to Jul 2027). In this series the audiobook usually follows the ebook (5 of 5 books).',
    )
  })

  it('reads as overdue once the window has passed', () => {
    const copy = releasePatternCopy(
      release({
        pattern: pattern({
          class: 'ebook_first',
          sample: 5,
          share: 5,
          expectedDate: '2026-07-28',
          expectedPrecision: 'month',
          expectedFrom: '2026-07-14',
          expectedTo: '2026-11-25',
        }),
      }),
      'audiobook',
      false,
      deps,
    )
    expect(copy?.summary).toContain('Audiobook was expected around Jul 2026 (Jul 2026 to Nov 2026) and is now overdue.')
  })

  it('names the print edition as the basis of the guess', () => {
    const copy = releasePatternCopy(
      release({ pattern: pattern({ class: 'audio_first', basis: 'print_edition', sample: null, share: null, expectedDate: '2027-01-05' }) }),
      'ebook',
      false,
      deps,
    )
    expect(copy?.icon).toBe('calendar')
    expect(copy?.summary).toBe('Ebook expected around Jan 5, 2027, the date of the print edition.')
  })

  it('explains an Audible Original without guessing a date', () => {
    const copy = releasePatternCopy(
      release({ pattern: pattern({ class: 'audio_only', basis: 'audible_original', sample: null, share: null, expectedDate: null }) }),
      'ebook',
      false,
      deps,
    )
    expect(copy).toEqual({
      icon: 'headphones',
      expectedLabel: null,
      summary: 'Audible Original: no ebook or print edition listed so far.',
      checked: null,
      nextCheck: null,
    })
  })

  it('shows headphones only for an unlisted, undated Audible Original row, leaving a hint-dated one to its warning', () => {
    const audioOnly = pattern({ class: 'audio_only', basis: 'audible_original', sample: null, share: null, expectedDate: null })
    expect(releasePatternIcon(release({ pattern: audioOnly }), false)).toBe('headphones')
    expect(releasePatternIcon(release({ status: 'expected', releaseDate: '2027-02-01', precision: 'day', pattern: audioOnly }), false)).toBeNull()
    expect(releasePatternIcon(release({ status: 'expected', releaseDate: null, pattern: audioOnly }), false)).toBeNull()
    expect(releasePatternIcon(release({ releaseDate: '2027-02-01', pattern: audioOnly }), false)).toBeNull()
    expect(
      releasePatternCopy(release({ status: 'expected', releaseDate: '2027-02-01', precision: 'day', pattern: audioOnly }), 'ebook', false, deps),
    ).toBeNull()
  })

  it('says nothing for an unknown or mixed history', () => {
    const unknown = release({ pattern: pattern({ class: 'unknown', basis: 'mixed', expectedDate: null }) })
    expect(releasePatternCopy(unknown, 'ebook', false, deps)).toBeNull()
    expect(releasePatternIcon(unknown, false)).toBeNull()
  })

  it('never marks an owned or dated format, or a pattern with no guess', () => {
    expect(releasePatternIcon(release(), true)).toBeNull()
    expect(releasePatternIcon(release({ status: 'dated', releaseDate: '2026-12-08' }), false)).toBeNull()
    expect(releasePatternIcon(release({ pattern: pattern({ expectedDate: null }) }), false)).toBeNull()
    expect(releasePatternIcon(release({ pattern: null }), false)).toBeNull()
    expect(releasePatternIcon(null, false)).toBeNull()
  })

  it('says a hinted date is not confirmed rather than not listed', () => {
    const copy = releasePatternCopy(release({ status: 'expected', checkedAt: null }), 'ebook', false, deps)
    expect(copy?.checked).toBe('Not confirmed yet: no store listing confirms this date for this format.')
  })

  it('keeps what the not-confirmed warning said, including the look-up offer for someone who may edit', () => {
    const expected = release({ status: 'expected', releaseDate: '2026-12-20', precision: 'day' })
    expect(releasePatternCopy(expected, 'ebook', false, deps, { editable: true })?.checked).toBe(
      'Not confirmed yet: no store listing confirms this date for this format, last checked 2 hours ago. Click the date to look it up or set your own.',
    )
    expect(releasePatternCopy(expected, 'ebook', false, deps, { editable: false })?.checked).toBe(
      'Not confirmed yet: no store listing confirms this date for this format, last checked 2 hours ago.',
    )
    expect(releasePatternCopy(release(), 'ebook', false, deps, { editable: true })?.checked).toBe('Not listed yet, last checked 2 hours ago.')
  })

  it('words an expected row by its own hint date, never a second date from the pattern', () => {
    const copy = releasePatternCopy(
      release({
        status: 'expected',
        releaseDate: '2026-12-20',
        precision: 'day',
        pattern: pattern({
          class: 'ebook_first',
          sample: 5,
          share: 5,
          expectedDate: '2027-03-23',
          expectedPrecision: 'month',
          expectedFrom: '2027-03-09',
          expectedTo: '2027-07-21',
        }),
      }),
      'audiobook',
      false,
      deps,
    )
    expect(copy?.expectedLabel).toBe('~Dec 20, 2026')
    expect(copy?.summary).toBe('Audiobook expected around Dec 20, 2026. In this series the audiobook usually follows the ebook (5 of 5 books).')
    expect(copy?.summary).not.toContain('2027')
  })

  it('does not call a hint the print edition date when the two differ', () => {
    const copy = releasePatternCopy(
      release({
        status: 'expected',
        releaseDate: '2027-01-10',
        precision: 'day',
        pattern: pattern({ class: 'audio_first', basis: 'print_edition', sample: null, share: null, expectedDate: '2027-01-05' }),
      }),
      'ebook',
      false,
      deps,
    )
    expect(copy?.summary).toBe('Ebook expected around Jan 10, 2027.')
  })

  it('adds when the probe checks next, and leaves it out when that is past or unknown', () => {
    expect(releasePatternCopy(release({ nextCheckAt: '2026-12-09T15:00:00Z' }), 'ebook', false, deps)?.nextCheck).toBe('Next check in 3 hours.')
    expect(releasePatternCopy(release({ nextCheckAt: '2026-12-09T09:00:00Z' }), 'ebook', false, deps)?.nextCheck).toBeNull()
    expect(releasePatternCopy(release({ nextCheckAt: null }), 'ebook', false, deps)?.nextCheck).toBeNull()
    expect(releasePatternCopy(release(), 'ebook', false, deps)?.nextCheck).toBeNull()
  })
})

describe('release pattern gap wording', () => {
  function ebookFirst(expectedDate: string, basis: MonitoredReleasePattern['basis'] = 'series') {
    return release({
      pattern: pattern({
        class: 'ebook_first',
        basis,
        sample: 5,
        share: 5,
        expectedDate,
        expectedPrecision: 'day',
        expectedFrom: null,
        expectedTo: null,
      }),
    })
  }

  it('says about N months when the gap is 45 days or more', () => {
    const copy = releasePatternCopy(ebookFirst('2027-03-23'), 'audiobook', false, deps, { otherDate: '2026-11-11' })
    expect(copy?.summary).toContain('In this series the audiobook usually comes about 4 months after the ebook (5 of 5 books).')
  })

  it('says about N weeks when the gap is under 45 days', () => {
    const copy = releasePatternCopy(ebookFirst('2026-12-09'), 'audiobook', false, deps, { otherDate: '2026-11-11' })
    expect(copy?.summary).toContain('In this series the audiobook usually comes about 4 weeks after the ebook (5 of 5 books).')
  })

  it('says about a year from 335 days up', () => {
    expect(releasePatternCopy(ebookFirst('2027-10-12'), 'audiobook', false, deps, { otherDate: '2026-11-11' })?.summary).toContain(
      'In this series the audiobook usually comes about a year after the ebook (5 of 5 books).',
    )
    expect(releasePatternCopy(ebookFirst('2027-10-11'), 'audiobook', false, deps, { otherDate: '2026-11-11' })?.summary).toContain(
      'about 11 months after the ebook',
    )
  })

  it('says about N years, rounded, from 548 days up', () => {
    expect(releasePatternCopy(ebookFirst('2028-05-12'), 'audiobook', false, deps, { otherDate: '2026-11-11' })?.summary).toContain(
      'In this series the audiobook usually comes about 2 years after the ebook (5 of 5 books).',
    )
    expect(releasePatternCopy(ebookFirst('2028-05-11'), 'audiobook', false, deps, { otherDate: '2026-11-11' })?.summary).toContain(
      'about a year after the ebook',
    )
    expect(releasePatternCopy(ebookFirst('2030-01-01'), 'audiobook', false, deps, { otherDate: '2026-11-11' })?.summary).toContain(
      'about 3 years after the ebook',
    )
  })

  it('words an audio-first author history from the ebook side', () => {
    const copy = releasePatternCopy(
      release({
        pattern: pattern({ class: 'audio_first', basis: 'author', sample: 10, share: 8, expectedDate: '2027-01-14', expectedPrecision: 'day' }),
      }),
      'ebook',
      false,
      deps,
      { otherDate: '2026-12-01' },
    )
    expect(copy?.summary).toContain("This author's ebooks usually come about 6 weeks after the audiobook (8 of 10 books).")
  })

  it("falls back to today's sentence without a day-precise date for the other format", () => {
    expect(releasePatternCopy(ebookFirst('2027-03-23'), 'audiobook', false, deps)?.summary).toContain(
      'In this series the audiobook usually follows the ebook (5 of 5 books).',
    )
    expect(releasePatternCopy(ebookFirst('2027-03-23'), 'audiobook', false, deps, { otherDate: '2026' })?.summary).toContain(
      'In this series the audiobook usually follows the ebook (5 of 5 books).',
    )
  })

  it('keeps the same-day sentence for a same-day history', () => {
    const copy = releasePatternCopy(release(), 'ebook', false, { ...deps, todayIso: '2026-12-08' }, { otherDate: '2026-12-01' })
    expect(copy?.summary).toContain('This series usually releases both formats together (5 of 6 books).')
  })
})

describe('otherFormatListedDate', () => {
  it("prefers the other format's dated probe row, then its catalog column", () => {
    const dated = workFixture({
      audioReleaseDate: '2026-01-01',
      formatReleases: { audiobook: release({ status: 'dated', releaseDate: '2026-02-02', precision: 'day', pattern: null }) },
    })
    expect(otherFormatListedDate(dated, 'ebook')).toBe('2026-02-02')
    const hinted = workFixture({
      audioReleaseDate: '2026-01-01',
      formatReleases: { audiobook: release({ status: 'expected', releaseDate: '2026-02-02', precision: 'day', pattern: null }) },
    })
    expect(otherFormatListedDate(hinted, 'ebook')).toBe('2026-01-01')
    expect(otherFormatListedDate(workFixture({ ebookReleaseDate: '2025-05-05' }), 'audiobook')).toBe('2025-05-05')
  })
})
