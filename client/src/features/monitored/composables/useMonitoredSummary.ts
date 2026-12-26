import { ref } from 'vue'
import type { MonitoredSummary } from '@bookorbit/types'
import { onSessionCleared } from '@/lib/session-reset'
import { fetchMonitoredSummary } from '../api/monitored'

/**
 * Module-scoped so the sidebar badge survives view remounts and every caller shares one fetch.
 * The badge is supplementary: a failed refresh leaves the previous number, or none at all.
 */
const summary = ref<MonitoredSummary | null>(null)
let fetchPromise: Promise<void> | null = null
let session = 0

onSessionCleared(() => {
  session += 1
  summary.value = null
  fetchPromise = null
})

export function useMonitoredSummary() {
  function fetchSummary(force = false): Promise<void> {
    if (!force && summary.value) return Promise.resolve()
    if (fetchPromise) return fetchPromise
    const current = session
    fetchPromise = fetchMonitoredSummary()
      .then((next) => {
        if (current === session) summary.value = next
      })
      .catch(() => {
        // Supplementary data; the badge simply stays as it was.
      })
      .finally(() => {
        if (current === session) fetchPromise = null
      })
    return fetchPromise
  }

  return { summary, fetchSummary }
}
