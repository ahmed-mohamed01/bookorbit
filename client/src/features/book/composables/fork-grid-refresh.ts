import { getCurrentScope, onScopeDispose } from 'vue'
import { PROGRESS_REFRESH_MIN_INTERVAL_MS } from './useBookProgressRefresh'
import { useBookEvents } from './useBookEvents'

const PROGRESS_ECHO_MS = 2_000

/**
 * The server announces every progress change a second time as "books changed", which names no cause. Following that echo at
 * once would reload an open grid on each page turn of a syncing device, so it waits out the progress interval instead.
 */
export function useForkGridRefresh(refreshOrder: () => Promise<void>) {
  let lastProgressAt = -Infinity
  // Judged as the event arrives: a hidden tab or a resting reader runs the callback long after. Null once a reload covers it.
  let changed: 'echo' | 'real' | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let dueWhenVisible = false

  function disarm() {
    if (timer !== null) clearTimeout(timer)
    timer = null
    dueWhenVisible = false
  }

  function runTrailing() {
    timer = null
    if (document.hidden) {
      dueWhenVisible = true
      return
    }
    dueWhenVisible = false
    void refreshOrder()
  }

  function handleVisibility() {
    if (!dueWhenVisible || document.hidden) return
    dueWhenVisible = false
    // Later than a progress refresh due at the same moment, which then cancels this one.
    timer = setTimeout(runTrailing, 0)
  }

  async function onBooksChanged() {
    const cause = changed
    changed = null
    if (cause === null) return
    if (cause === 'echo') {
      if (timer === null && !dueWhenVisible) timer = setTimeout(runTrailing, PROGRESS_REFRESH_MIN_INTERVAL_MS)
      return
    }
    disarm()
    await refreshOrder()
  }

  function onProgress() {
    changed = null
    disarm()
    return refreshOrder()
  }

  const stop = useBookEvents().onBookProgressChanged(() => {
    lastProgressAt = Date.now()
  })
  const stopChanges = useBookEvents().onBooksChanged(() => {
    if (Date.now() - lastProgressAt > PROGRESS_ECHO_MS) changed = 'real'
    else changed ??= 'echo'
  })
  document.addEventListener('visibilitychange', handleVisibility)
  if (getCurrentScope()) {
    onScopeDispose(() => {
      stop()
      stopChanges()
      disarm()
      document.removeEventListener('visibilitychange', handleVisibility)
    })
  }

  return { onBooksChanged, onProgress }
}
