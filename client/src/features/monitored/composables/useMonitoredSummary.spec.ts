import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MonitoredSummary } from '@bookorbit/types'
import { clearSessionState } from '@/lib/session-reset'
import { useMonitoredSummary } from './useMonitoredSummary'

const fetchMonitoredSummary = vi.hoisted(() => vi.fn<() => Promise<MonitoredSummary>>())
vi.mock('../api/monitored', () => ({ fetchMonitoredSummary }))

const summaryOf = (releases: number) => ({ releases }) as MonitoredSummary

describe('useMonitoredSummary', () => {
  beforeEach(() => {
    clearSessionState()
    fetchMonitoredSummary.mockReset()
  })

  it('asks again for whoever signs in next', async () => {
    const { summary, fetchSummary } = useMonitoredSummary()
    fetchMonitoredSummary.mockResolvedValueOnce(summaryOf(12)).mockResolvedValueOnce(summaryOf(1))
    await fetchSummary()
    expect(summary.value?.releases).toBe(12)

    clearSessionState()
    expect(summary.value).toBeNull()

    await fetchSummary()
    expect(summary.value?.releases).toBe(1)
  })

  it('drops an answer that arrives after its reader signed out', async () => {
    const { summary, fetchSummary } = useMonitoredSummary()
    let answer!: (value: MonitoredSummary) => void
    fetchMonitoredSummary.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValueOnce(summaryOf(1))
    void fetchSummary()
    clearSessionState()
    await fetchSummary()
    answer(summaryOf(12))
    await flushPromises()
    expect(summary.value?.releases).toBe(1)
  })
})
