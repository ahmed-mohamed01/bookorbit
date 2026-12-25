import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookProgressChangedEvent } from '@bookorbit/types'

const listeners = vi.hoisted(() => ({
  progress: new Set<(event: BookProgressChangedEvent) => void>(),
  books: new Set<() => void>(),
}))

vi.mock('../useBookEvents', () => ({
  useBookEvents: () => ({
    onBookProgressChanged: (callback: (event: BookProgressChangedEvent) => void) => {
      listeners.progress.add(callback)
      return () => listeners.progress.delete(callback)
    },
    onBooksChanged: (callback: () => void) => {
      listeners.books.add(callback)
      return () => listeners.books.delete(callback)
    },
  }),
}))

import { useForkGridRefresh } from '../fork-grid-refresh'
import { PROGRESS_REFRESH_MIN_INTERVAL_MS, useBookProgressRefresh } from '../useBookProgressRefresh'
import { useRefreshOnBookChanges } from '../useRefreshOnBookChanges'

let scope: EffectScope
let refreshOrder: ReturnType<typeof vi.fn<() => Promise<void>>>

function setup() {
  return scope.run(() => useForkGridRefresh(refreshOrder))!
}

function setupSubscribed() {
  scope.run(() => {
    const { onBooksChanged, onProgress } = useForkGridRefresh(refreshOrder)
    useRefreshOnBookChanges(onBooksChanged, false)
    useBookProgressRefresh(onProgress)
  })
}

function emitProgress() {
  for (const listener of listeners.progress) listener({ bookId: 12, progress: 40, source: 'koreader' })
}

function emitBooksChanged() {
  for (const listener of listeners.books) listener()
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useForkGridRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    scope = effectScope()
    refreshOrder = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    setHidden(false)
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'hidden')
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it('holds the echo of a progress change back to one trailing reload', async () => {
    const { onBooksChanged } = setup()
    emitProgress()
    await vi.advanceTimersByTimeAsync(500)
    emitBooksChanged()
    await onBooksChanged()
    emitBooksChanged()
    await onBooksChanged()

    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS - 1)
    expect(refreshOrder).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refreshOrder).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS * 2)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('reloads at most once per interval while a device keeps syncing', async () => {
    const reloads: number[] = []
    refreshOrder.mockImplementation(async () => {
      reloads.push(Date.now())
    })
    setupSubscribed()

    for (let elapsed = 0; elapsed < 120_000; elapsed += 3_000) {
      emitProgress()
      await vi.advanceTimersByTimeAsync(500)
      emitBooksChanged()
      await vi.advanceTimersByTimeAsync(2_500)
    }

    expect(reloads.length).toBeGreaterThanOrEqual(4)
    const gaps = reloads.slice(1).map((at, i) => at - reloads[i]!)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(PROGRESS_REFRESH_MIN_INTERVAL_MS)
  })

  it('follows a change with no recent progress at once', async () => {
    const { onBooksChanged } = setup()
    emitBooksChanged()
    await onBooksChanged()
    expect(refreshOrder).toHaveBeenCalledOnce()

    emitProgress()
    await vi.advanceTimersByTimeAsync(3_000)
    emitBooksChanged()
    await onBooksChanged()
    expect(refreshOrder).toHaveBeenCalledTimes(2)
  })

  it.each(['onProgress', 'onBooksChanged'] as const)('drops the trailing reload once %s has reloaded', async (handler) => {
    const handlers = setup()
    emitProgress()
    emitBooksChanged()
    await handlers.onBooksChanged()
    await vi.advanceTimersByTimeAsync(3_000)
    emitBooksChanged()

    await handlers[handler]()
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS * 2)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('waits for a hidden document to be looked at', async () => {
    const { onBooksChanged } = setup()
    emitProgress()
    emitBooksChanged()
    await onBooksChanged()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS)
    expect(refreshOrder).not.toHaveBeenCalled()

    setHidden(false)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('reloads once when a trailing and a progress refresh are both due as the tab is shown', async () => {
    setupSubscribed()
    emitProgress()
    await vi.advanceTimersByTimeAsync(500)
    emitBooksChanged()
    await vi.advanceTimersByTimeAsync(1_500)
    refreshOrder.mockClear()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS - 3_000)
    emitProgress()
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS)
    expect(refreshOrder).not.toHaveBeenCalled()

    setHidden(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('reloads once when a tab hidden through a sync is shown again', async () => {
    setupSubscribed()
    setHidden(true)
    emitProgress()
    await vi.advanceTimersByTimeAsync(500)
    emitBooksChanged()
    await vi.advanceTimersByTimeAsync(4_500)
    expect(refreshOrder).not.toHaveBeenCalled()

    setHidden(false)
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS * 2)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('follows a change made while the tab was hidden as soon as it is shown', async () => {
    setupSubscribed()
    setHidden(true)
    emitBooksChanged()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(refreshOrder).not.toHaveBeenCalled()

    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('counts a change that lands while a reload is running', async () => {
    let finish = () => {}
    refreshOrder.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    setupSubscribed()
    emitBooksChanged()
    await vi.advanceTimersByTimeAsync(0)
    emitBooksChanged()
    finish()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshOrder).toHaveBeenCalledTimes(2)
  })

  it('leaves no trailing reload when a progress refresh already covered the change', async () => {
    const { onBooksChanged, onProgress } = setup()
    emitBooksChanged()
    emitProgress()
    await onProgress()
    await onBooksChanged()
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS * 2)
    expect(refreshOrder).toHaveBeenCalledOnce()
  })

  it('stops with its scope', async () => {
    const { onBooksChanged } = setup()
    emitProgress()
    emitBooksChanged()
    await onBooksChanged()
    scope.stop()
    expect(listeners.progress.size).toBe(0)
    expect(listeners.books.size).toBe(0)
    await vi.advanceTimersByTimeAsync(PROGRESS_REFRESH_MIN_INTERVAL_MS)
    setHidden(false)
    expect(refreshOrder).not.toHaveBeenCalled()
  })
})
