const KEY = 'bookorbit.discover.expectToday'

function storageKey(userId: number) {
  return `${KEY}.${userId}`
}

/** Whether the reader's last first page had a pick for today, so its header space is kept while the next one loads. */
export function expectsToday(userId: number | undefined): boolean {
  if (userId === undefined) return false
  try {
    return localStorage.getItem(storageKey(userId)) === '1'
  } catch {
    return false
  }
}

export function rememberToday(userId: number | undefined, hasToday: boolean) {
  if (userId === undefined) return
  try {
    if (hasToday) localStorage.setItem(storageKey(userId), '1')
    else localStorage.removeItem(storageKey(userId))
  } catch {
    // Storage can be full or blocked; the header then simply is not reserved.
  }
}
