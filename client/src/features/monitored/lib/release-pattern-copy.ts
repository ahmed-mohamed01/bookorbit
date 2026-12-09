import type { MonitoredDatePrecision, MonitoredFormat, MonitoredFormatRelease, MonitoredReleasePattern, MonitoredWork } from '@bookorbit/types'

export type ReleasePatternIcon = 'calendar' | 'hourglass' | 'headphones'

export interface ReleasePatternCopy {
  icon: ReleasePatternIcon
  /** "~Dec 8, 2026" for a slot that has no date of its own; null when the pattern guesses none. */
  expectedLabel: string | null
  /** The guess and why it was made, shared by the tooltip and the popover's basis line. */
  summary: string
  /** How fresh the miss is; the popover already says when it was checked, so only the tooltip adds it. */
  checked: string | null
  /** When the probe looks again, the tooltip's last sentence; null when nothing is planned ahead. */
  nextCheck: string | null
}

export interface ReleasePatternCopyDeps {
  t: (key: string, params?: Record<string, unknown>) => string
  dateLabel: (value: string | null, precision: MonitoredDatePrecision | null) => string | null
  relative: (iso: string) => string
  todayIso: string
  nowMs: number
}

export interface ReleasePatternContext {
  /** The other format's listed date, which turns a history pattern into a gap the owner can read. */
  otherDate?: string | null
  /** May look the date up, which the not-confirmed sentence then offers. */
  editable?: boolean
}

interface Guess {
  date: string
  precision: MonitoredDatePrecision | null
  from: string | null
  to: string | null
  /** The format's own hint replaced the pattern's date, so the basis wording must not name another date. */
  hinted: boolean
}

const HISTORY_KEYS: Partial<Record<MonitoredReleasePattern['class'], string>> = {
  same_day: 'sameDay',
  ebook_first: 'ebookFirst',
  audio_first: 'audioFirst',
}

const DAY_DATE = /^\d{4}-\d{2}-\d{2}/
const DAY_MS = 86_400_000
const WEEKS_BELOW_DAYS = 45
const DAYS_PER_MONTH = 30.44
const YEAR_FROM_DAYS = 335
const YEARS_FROM_DAYS = 548
const DAYS_PER_YEAR = 365.25

/**
 * Which marker a format shows for its release pattern, or null for none. A pattern is only a guess
 * for a format nothing confirms yet, so an owned or dated format never carries one.
 */
export function releasePatternIcon(release: MonitoredFormatRelease | null | undefined, owned: boolean): ReleasePatternIcon | null {
  const pattern = release?.pattern
  if (owned || !release || !pattern || release.status === 'dated') return null
  if (pattern.class === 'audio_only') return release.status === 'unlisted' && !release.releaseDate ? 'headphones' : null
  if (pattern.class === 'unknown' || !pattern.expectedDate) return null
  return pattern.class === 'same_day' || pattern.basis === 'print_edition' ? 'calendar' : 'hourglass'
}

/** The other format's listed date: its confirmed probe date, else the work's catalog column for it. */
export function otherFormatListedDate(work: MonitoredWork, format: MonitoredFormat): string | null {
  const other: MonitoredFormat = format === 'ebook' ? 'audiobook' : 'ebook'
  const release = work.formatReleases?.[other]
  if (release?.status === 'dated' && release.releaseDate) return release.releaseDate
  return (other === 'ebook' ? work.ebookReleaseDate : work.audioReleaseDate) ?? null
}

function precisionLength(precision: MonitoredDatePrecision | null): number {
  if (precision === 'year') return 4
  if (precision === 'month') return 7
  return 10
}

function isOverdue(guess: Guess, todayIso: string): boolean {
  const end = guess.to ?? guess.date
  const length = guess.to ? end.length : Math.min(end.length, precisionLength(guess.precision))
  return end.slice(0, length) < todayIso.slice(0, length)
}

/** A hinted date on an unconfirmed row is the one the slot already shows, so the marker repeats it instead of a second date. */
function guessOf(release: MonitoredFormatRelease, pattern: MonitoredReleasePattern): Guess | null {
  if (release.status === 'expected' && release.releaseDate) {
    return { date: release.releaseDate, precision: release.precision, from: null, to: null, hinted: release.releaseDate !== pattern.expectedDate }
  }
  if (!pattern.expectedDate) return null
  return { date: pattern.expectedDate, precision: pattern.expectedPrecision, from: pattern.expectedFrom, to: pattern.expectedTo, hinted: false }
}

function expectedSentence(
  pattern: MonitoredReleasePattern,
  guess: Guess,
  format: MonitoredFormat,
  date: string,
  deps: ReleasePatternCopyDeps,
): string {
  const { t } = deps
  const name = t(`monitored.formats.${format}`)
  const overdue = isOverdue(guess, deps.todayIso)
  if (pattern.basis === 'print_edition' && !guess.hinted) {
    return t(overdue ? 'monitored.slot.pattern.printEditionOverdue' : 'monitored.slot.pattern.printEdition', { format: name, date })
  }
  const from = guess.precision === 'month' ? deps.dateLabel(guess.from, 'month') : null
  const to = guess.precision === 'month' ? deps.dateLabel(guess.to, 'month') : null
  if (from && to && from !== to) {
    return t(overdue ? 'monitored.slot.pattern.expectedWindowOverdue' : 'monitored.slot.pattern.expectedWindow', { format: name, date, from, to })
  }
  return t(overdue ? 'monitored.slot.pattern.expectedOverdue' : 'monitored.slot.pattern.expected', { format: name, date })
}

/** Days between the guess and the other format's listed date, or null when either is not known to the day. */
function gapDays(pattern: MonitoredReleasePattern, otherDate: string | null | undefined): number | null {
  if (!pattern.expectedDate || !otherDate || !DAY_DATE.test(pattern.expectedDate) || !DAY_DATE.test(otherDate)) return null
  const gap = Math.abs(Date.parse(`${pattern.expectedDate.slice(0, 10)}T00:00:00Z`) - Date.parse(`${otherDate.slice(0, 10)}T00:00:00Z`)) / DAY_MS
  return Number.isFinite(gap) && gap > 0 ? gap : null
}

function gapLabel(days: number, deps: ReleasePatternCopyDeps): string {
  if (days < WEEKS_BELOW_DAYS) return deps.t('monitored.slot.pattern.gapWeeks', { count: Math.max(1, Math.round(days / 7)) })
  if (days >= YEARS_FROM_DAYS) return deps.t('monitored.slot.pattern.gapYears', { count: Math.max(2, Math.round(days / DAYS_PER_YEAR)) })
  if (days >= YEAR_FROM_DAYS) return deps.t('monitored.slot.pattern.gapYears', { count: 1 })
  return deps.t('monitored.slot.pattern.gapMonths', { count: Math.max(1, Math.round(days / DAYS_PER_MONTH)) })
}

function historySentence(pattern: MonitoredReleasePattern, context: ReleasePatternContext, deps: ReleasePatternCopyDeps): string | null {
  const kind = HISTORY_KEYS[pattern.class]
  if (!kind || (pattern.basis !== 'series' && pattern.basis !== 'author')) return null
  if (pattern.share == null || pattern.sample == null) return null
  const counts = { share: pattern.share, sample: pattern.sample }
  const gap = pattern.class === 'same_day' ? null : gapDays(pattern, context.otherDate)
  if (gap !== null) return deps.t(`monitored.slot.pattern.${pattern.basis}.${kind}Gap`, { ...counts, gap: gapLabel(gap, deps) })
  return deps.t(`monitored.slot.pattern.${pattern.basis}.${kind}`, counts)
}

function checkedSentence(release: MonitoredFormatRelease, context: ReleasePatternContext, deps: ReleasePatternCopyDeps): string {
  const confirming = release.status === 'expected'
  const prefix = confirming ? 'notConfirmed' : 'notListed'
  const sentence = release.checkedAt
    ? deps.t(`monitored.slot.pattern.${prefix}Checked`, { when: deps.relative(release.checkedAt) })
    : deps.t(`monitored.slot.pattern.${prefix}`)
  return confirming && context.editable ? `${sentence} ${deps.t('monitored.slot.pattern.lookUp')}` : sentence
}

function nextCheckSentence(release: MonitoredFormatRelease, deps: ReleasePatternCopyDeps): string | null {
  const next = release.nextCheckAt
  if (!next) return null
  const at = Date.parse(next)
  if (!Number.isFinite(at) || at <= deps.nowMs) return null
  return deps.t('monitored.slot.pattern.nextCheck', { when: deps.relative(next) })
}

/** Everything a release pattern marker says, worded once for the tooltip and the popover. */
export function releasePatternCopy(
  release: MonitoredFormatRelease | null | undefined,
  format: MonitoredFormat,
  owned: boolean,
  deps: ReleasePatternCopyDeps,
  context: ReleasePatternContext = {},
): ReleasePatternCopy | null {
  const icon = releasePatternIcon(release, owned)
  const pattern = release?.pattern
  if (!icon || !release || !pattern) return null
  const nextCheck = nextCheckSentence(release, deps)
  if (icon === 'headphones') {
    return { icon, expectedLabel: null, summary: deps.t('monitored.slot.pattern.audioOnly'), checked: null, nextCheck }
  }
  const guess = guessOf(release, pattern)
  const date = guess ? deps.dateLabel(guess.date, guess.precision) : null
  if (!guess || !date) return null
  const summary = [expectedSentence(pattern, guess, format, date, deps), historySentence(pattern, context, deps)].filter(Boolean).join(' ')
  return {
    icon,
    expectedLabel: deps.t('monitored.slot.pattern.expectedShort', { date }),
    summary,
    checked: checkedSentence(release, context, deps),
    nextCheck,
  }
}
