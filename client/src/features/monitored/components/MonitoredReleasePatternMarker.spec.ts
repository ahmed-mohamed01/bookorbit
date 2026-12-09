import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { MonitoredFormatRelease, MonitoredReleasePattern } from '@bookorbit/types'
import MonitoredReleasePatternMarker from './MonitoredReleasePatternMarker.vue'
import MonitoredSlotDates from './MonitoredSlotDates.vue'
import type { MonitoredReleaseRow } from '../composables/useReleaseRows'

// The tooltip and popover bodies are teleported by the UI layer; these keep them inline and readable.
const passthrough = { template: '<div><slot /></div>' }
const stubs = {
  Popover: passthrough,
  PopoverTrigger: passthrough,
  PopoverContent: passthrough,
  TooltipProvider: passthrough,
  Tooltip: passthrough,
  TooltipTrigger: passthrough,
  TooltipContent: passthrough,
}

function pattern(overrides: Partial<MonitoredReleasePattern> = {}): MonitoredReleasePattern {
  return {
    class: 'same_day',
    basis: 'series',
    sample: 6,
    share: 5,
    expectedDate: '2099-12-08',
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
    checkedAt: null,
    dateChangedAt: null,
    previousReleaseDate: null,
    previousPrecision: null,
    suggested: null,
    pattern: pattern(),
    ...overrides,
  }
}

function row(overrides: Partial<MonitoredReleaseRow> = {}): MonitoredReleaseRow {
  return {
    format: 'ebook',
    label: 'Ebook release',
    value: 'Not announced yet',
    date: null,
    muted: true,
    unconfirmed: false,
    unconfirmedHint: '',
    source: 'hardcover_edition',
    details: [],
    suggestion: null,
    suggestionHint: '',
    editable: true,
    dates: { candidates: [], unavailable: [], empty: [], loading: false, loaded: false, error: null, saving: false },
    ...overrides,
  }
}

function mountMarker(props: Partial<InstanceType<typeof MonitoredReleasePatternMarker>['$props']> = {}) {
  return mount(MonitoredReleasePatternMarker, {
    props: { format: 'ebook' as const, release: release(), owned: false, interactive: true, ...props },
    global: { stubs },
  })
}

describe('MonitoredReleasePatternMarker', () => {
  it('shows a calendar icon with the guess and its basis for a same-day series', () => {
    const wrapper = mountMarker()
    const marker = wrapper.get('[data-testid="release-pattern-marker"]')
    expect(marker.attributes('data-icon')).toBe('calendar')
    expect(wrapper.get('[data-testid="release-pattern-tooltip"]').text()).toContain(
      'This series usually releases both formats together (5 of 6 books).',
    )
    expect(wrapper.text()).toContain('Not listed yet.')
  })

  it('shows an hourglass for a format that usually follows the other, and headphones for an Audible Original', () => {
    expect(
      mountMarker({ format: 'audiobook', release: release({ pattern: pattern({ class: 'ebook_first' }) }) })
        .get('[data-testid="release-pattern-marker"]')
        .attributes('data-icon'),
    ).toBe('hourglass')
    const original = mountMarker({ release: release({ pattern: pattern({ class: 'audio_only', basis: 'audible_original', expectedDate: null }) }) })
    expect(original.get('[data-testid="release-pattern-marker"]').attributes('data-icon')).toBe('headphones')
    expect(original.text()).toContain('Audible Original: no ebook or print edition listed so far.')
    expect(original.text()).not.toContain('You can still request an ebook.')
  })

  it('renders nothing for an owned, dated or unknown format', () => {
    expect(mountMarker({ owned: true }).find('[data-testid="release-pattern-marker"]').exists()).toBe(false)
    expect(
      mountMarker({ release: release({ status: 'dated', releaseDate: '2026-12-08' }) })
        .find('[data-testid="release-pattern-marker"]')
        .exists(),
    ).toBe(false)
    expect(
      mountMarker({ release: release({ pattern: pattern({ class: 'unknown', basis: 'mixed', expectedDate: null }) }) })
        .find('[data-testid="release-pattern-marker"]')
        .exists(),
    ).toBe(false)
    expect(mountMarker({ release: null }).find('[data-testid="release-pattern-marker"]').exists()).toBe(false)
  })

  it('ends the tooltip with the next check when one is planned ahead', () => {
    const ahead = mountMarker({ release: release({ nextCheckAt: new Date(Date.now() + 3 * 3_600_000).toISOString() }) })
    expect(ahead.get('[data-testid="release-pattern-next-check"]').text()).toBe('Next check in 3 hours.')
    const past = mountMarker({ release: release({ nextCheckAt: new Date(Date.now() - 3_600_000).toISOString() }) })
    expect(past.find('[data-testid="release-pattern-next-check"]').exists()).toBe(false)
  })

  it('is only a tooltip for a viewer who cannot look dates up', async () => {
    const wrapper = mountMarker({ interactive: false })
    const marker = wrapper.get('[data-testid="release-pattern-marker"]')
    expect(marker.element.tagName).toBe('SPAN')
    await marker.trigger('click')
    expect(wrapper.emitted('open')).toBeUndefined()
  })
})

describe('MonitoredSlotDates release pattern', () => {
  function mountDates(open = false, overrides: { row?: MonitoredReleaseRow; release?: MonitoredFormatRelease; otherDate?: string | null } = {}) {
    return mount(MonitoredSlotDates, {
      props: {
        format: 'ebook' as const,
        row: overrides.row ?? row(),
        release: overrides.release ?? release(),
        otherDate: overrides.otherDate ?? null,
        owned: false,
        label: '~Dec 8, 2099',
        open,
        canManage: true,
        refreshing: false,
      },
      global: { stubs },
    })
  }

  it('opens the release date popover from the marker', async () => {
    const wrapper = mountDates()
    await wrapper.get('[data-testid="release-pattern-marker"]').trigger('click')
    expect(wrapper.emitted('open-change')).toEqual([['ebook', true]])
  })

  it('hides the not-confirmed warning while the marker shows, and folds its wording into the marker', () => {
    const expected = release({ status: 'expected', releaseDate: '2099-12-20', precision: 'day' })
    const wrapper = mountDates(false, { row: row({ unconfirmed: true, unconfirmedHint: 'warning' }), release: expected })
    expect(wrapper.find('[data-testid="release-pattern-marker"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="release-date-unconfirmed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="release-pattern-tooltip"]').text()).toContain(
      'Not confirmed yet: no store listing confirms this date for this format. Click the date to look it up or set your own.',
    )
    expect(wrapper.get('[data-testid="release-pattern-tooltip"]').text()).toContain('Ebook expected around Dec 20, 2099.')
  })

  it('keeps the not-confirmed warning when no marker shows', () => {
    const expected = release({ status: 'expected', releaseDate: '2099-12-20', precision: 'day', pattern: null })
    const wrapper = mountDates(false, { row: row({ unconfirmed: true, unconfirmedHint: 'warning' }), release: expected })
    expect(wrapper.find('[data-testid="release-pattern-marker"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="release-date-unconfirmed"]').exists()).toBe(true)
  })

  it('states the gap from the other format in the popover basis line', () => {
    const audioFirst = release({
      pattern: pattern({ class: 'audio_first', sample: 5, share: 5, expectedDate: '2099-08-01', expectedPrecision: 'day' }),
    })
    const wrapper = mountDates(true, { release: audioFirst, otherDate: '2099-04-01' })
    expect(wrapper.get('[data-testid="release-date-basis"]').text()).toBe(
      'Ebook expected around Aug 1, 2099. In this series the ebook usually comes about 4 months after the audiobook (5 of 5 books).',
    )
  })

  it('ends the popover basis line with the next check, without the last-checked part the header shows', () => {
    const checked = release({
      checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      nextCheckAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    })
    const wrapper = mountDates(true, { release: checked })
    const basis = wrapper.get('[data-testid="release-date-basis"]').text()
    expect(basis).toMatch(
      /^Ebook expected around Dec 8, 2099\. This series usually releases both formats together \(5 of 6 books\)\. Next check .+\.$/,
    )
    expect(basis).not.toContain('last checked')
  })

  it("adds the marker's summary to the date's own tooltip for a viewer who cannot edit", () => {
    const wrapper = mountDates(false, { row: row({ editable: false, details: ['From Hardcover.'] }) })
    expect(wrapper.find('[data-testid="release-date-basis"]').exists()).toBe(false)
    const lines = wrapper
      .get('[data-testid="release-date-tooltip"]')
      .findAll('span')
      .map((line) => line.text())
    expect(lines).toEqual([
      'From Hardcover.',
      'Ebook expected around Dec 8, 2099. This series usually releases both formats together (5 of 6 books).',
    ])
  })

  it('leaves the read-only date tooltip as it was when no marker shows', () => {
    const wrapper = mountDates(false, { row: row({ editable: false, details: ['From Hardcover.'] }), release: release({ pattern: null }) })
    expect(
      wrapper
        .get('[data-testid="release-date-tooltip"]')
        .findAll('span')
        .map((line) => line.text()),
    ).toEqual(['From Hardcover.'])
  })

  it('states the basis of the guess in the popover', () => {
    const wrapper = mountDates(true)
    expect(wrapper.get('[data-testid="release-date-basis"]').text()).toBe(
      'Ebook expected around Dec 8, 2099. This series usually releases both formats together (5 of 6 books).',
    )
  })
})
