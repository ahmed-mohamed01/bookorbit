export interface StartTime {
  hour: number
  minute: number
}

export interface RunWindow {
  startHour: number
  minute: number
  /** Whole hours the window stays open. */
  hours: number
}

const DAY_HOURS = 24

function fieldsOf(cron: string | null): string[] {
  return (cron ?? '').trim().split(/\s+/)
}

/** The time of day a schedule starts at, or null when it does not start at one plain time. */
export function startOf(cron: string | null): StartTime | null {
  const [minute = '', hour = '', ...rest] = fieldsOf(cron)
  if (rest.length !== 3 || !/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null
  return Number(hour) < DAY_HOURS && Number(minute) < 60 ? { hour: Number(hour), minute: Number(minute) } : null
}

/** The same schedule at another time of day, its days kept. */
export function withStart(cron: string, { hour, minute }: StartTime): string {
  return [minute, hour, ...fieldsOf(cron).slice(2)].join(' ')
}

export function isDaily(cron: string | null): boolean {
  return startOf(cron) !== null && fieldsOf(cron).slice(2).join(' ') === '* * *'
}

/** The one weekday a weekly schedule runs on, Sunday being 0, or null for any other schedule. */
export function weekdayOf(cron: string | null): number | null {
  const [, , day, month, weekday = ''] = fieldsOf(cron)
  return startOf(cron) && day === '*' && month === '*' && /^[0-7]$/.test(weekday) ? Number(weekday) % 7 : null
}

/** The hours a schedule indexes in, or null when it does not start at one plain time of day. */
export function runWindow(cron: string | null, hours: number): RunWindow | null {
  const start = startOf(cron)
  if (!start || !Number.isInteger(hours) || hours < 1 || hours > DAY_HOURS) return null
  return { startHour: start.hour, minute: start.minute, hours }
}

/** Whether the window is open during the given hour of the day, past midnight included. */
export function isHourInWindow(window: RunWindow, hour: number): boolean {
  return (hour - window.startHour + DAY_HOURS) % DAY_HOURS < window.hours
}
