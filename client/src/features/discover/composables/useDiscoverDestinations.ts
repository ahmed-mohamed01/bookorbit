import { onScopeDispose, shallowRef } from 'vue'
import { BOOK_REQUEST_MEDIA_KINDS, Permission, type BookRequestMediaKind, type Library, type RequestDestination } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useRequestDestinationDefault } from '@/features/book-requests/composables/useRequestDestinationDefault'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { isCurrentSession, type DiscoverSession } from './discover-session'

export interface DestinationPrompt {
  kinds: BookRequestMediaKind[]
  libraries: Library[]
}

export function useDiscoverDestinations() {
  const { hasPermission } = usePermissions()
  const { libraries, fetchLibraries } = useLibraries()
  const { load, defaultFor, resolveDestination } = useRequestDestinationDefault()
  const prompt = shallowRef<DestinationPrompt | null>(null)
  let resolvePrompt: ((answer: boolean) => void) | undefined
  let disposed = false

  function closePrompt(answer: boolean) {
    prompt.value = null
    resolvePrompt?.(answer)
    resolvePrompt = undefined
  }

  function cancelDestinations() {
    closePrompt(false)
  }

  function chooseDestinations(current: DiscoverSession, selected: Partial<Record<BookRequestMediaKind, RequestDestination>>) {
    if (!isCurrentSession(current) || !prompt.value) return
    Object.assign(current.destinations, selected)
    closePrompt(true)
  }

  async function prepareDestinations(current: DiscoverSession, kinds: readonly BookRequestMediaKind[]): Promise<boolean> {
    if (!hasPermission(Permission.BookRequestAutoApprove) || kinds.every((kind) => current.destinations[kind])) return true
    await Promise.all([fetchLibraries(), load()])
    if (!isCurrentSession(current)) return false

    const missing = kinds.filter((kind) => {
      if (current.destinations[kind]) return false
      const resolved = resolveDestination(libraries.value, undefined, true, kind)
      if (resolved.libraryId !== null) current.destinations[kind] = resolved
      return resolved.libraryId === null && defaultFor(kind).libraryId === null
    })
    // With no choices, the submission can still join an existing request or return its refusal.
    if (missing.length === 0 || libraries.value.length === 0) return true
    if (disposed) return false

    return new Promise((resolve) => {
      resolvePrompt = resolve
      prompt.value = { kinds: BOOK_REQUEST_MEDIA_KINDS.filter((kind) => missing.includes(kind)), libraries: libraries.value }
    })
  }

  onScopeDispose(() => {
    disposed = true
    cancelDestinations()
  })

  return { prompt, prepareDestinations, chooseDestinations, cancelDestinations }
}
