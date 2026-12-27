import { shallowRef, watch } from 'vue'
import { toast } from 'vue-sonner'
import type { DiscoverDismissalsResponse, DiscoveryMute } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { deleteDiscoverMute, fetchDiscoverDismissals, fetchDiscoverMutes, undoDiscoverDismissal } from '../api/discover'
import { isCurrentSession, useDiscoverSession } from './discover-session'
import { clearDiscoverDismissal } from './useDiscoverDismissals'

export function useDiscoverHidden(onChange: () => void) {
  const session = useDiscoverSession()
  const kind = shallowRef<'books' | 'mutes' | null>(null)
  const books = shallowRef<DiscoverDismissalsResponse | null>(null)
  const mutes = shallowRef<DiscoveryMute[]>([])
  const page = shallowRef(1)
  const loading = shallowRef(false)
  const error = shallowRef(false)
  const pending = shallowRef(false)
  let flight = 0

  async function load() {
    const owner = session.value
    if (!owner || !kind.value) return
    const current = ++flight
    const valid = () => current === flight && isCurrentSession(owner)
    loading.value = true
    error.value = false
    try {
      if (kind.value === 'books') {
        const answer = await fetchDiscoverDismissals(page.value)
        if (valid()) books.value = answer
      } else {
        const answer = await fetchDiscoverMutes()
        if (valid()) mutes.value = answer
      }
    } catch {
      if (valid()) error.value = true
    } finally {
      if (valid()) loading.value = false
    }
  }

  function close() {
    flight += 1
    kind.value = null
    books.value = null
    mutes.value = []
    loading.value = false
    error.value = false
  }

  function open(value: 'books' | 'mutes') {
    close()
    kind.value = value
    page.value = 1
    void load()
  }

  function setPage(value: number) {
    if (loading.value || pending.value || value === books.value?.page) return
    page.value = value
    books.value = null
    void load()
  }

  async function remove(target: string | DiscoveryMute) {
    const owner = session.value
    if (!owner || pending.value) return
    pending.value = true
    try {
      if (typeof target === 'string') {
        await undoDiscoverDismissal(target)
        if (isCurrentSession(owner)) clearDiscoverDismissal(owner, target)
      } else {
        await deleteDiscoverMute(target)
      }
      if (!isCurrentSession(owner)) return
      if (books.value) page.value = books.value.page
      onChange()
      await load()
    } catch {
      if (isCurrentSession(owner)) toast.error(i18n.global.t('recommendations.hidden.changeFailed'))
    } finally {
      if (isCurrentSession(owner)) pending.value = false
    }
  }

  watch(
    session,
    () => {
      pending.value = false
      close()
    },
    { flush: 'sync' },
  )

  return { kind, books, mutes, page, loading, error, pending, open, close, load, setPage, remove }
}
