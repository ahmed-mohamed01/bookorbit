import { useI18n } from 'vue-i18n'
import type { MonitoredFormat, MonitoredFormatRelease } from '@bookorbit/types'
import { relativeTimestamp } from '@/lib/relative-time'
import { releasePatternCopy, type ReleasePatternContext, type ReleasePatternCopy } from '../lib/release-pattern-copy'
import { useMonitoredDateLabel } from './useMonitoredDateLabel'

/** The release pattern wording with this component's locale, so the marker and the popover read the same. */
export function useReleasePatternCopy() {
  const { t } = useI18n()
  const dateLabel = useMonitoredDateLabel('short')

  return function describe(
    release: MonitoredFormatRelease | null | undefined,
    format: MonitoredFormat,
    owned: boolean,
    context: ReleasePatternContext = {},
  ): ReleasePatternCopy | null {
    const now = new Date()
    return releasePatternCopy(
      release,
      format,
      owned,
      {
        t: (key, params) => (params ? t(key, params) : t(key)),
        dateLabel,
        relative: relativeTimestamp,
        todayIso: now.toISOString().slice(0, 10),
        nowMs: now.getTime(),
      },
      context,
    )
  }
}
