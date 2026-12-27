import { shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { toast } from 'vue-sonner'
import type { DiscoverItem, DiscoverLatestCard, DiscoverSavedResponse } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { fetchDiscoverSaved, saveDiscoverBook, setDiscoverListSaved, unsaveDiscoverBook } from '../api/discover'
import { isCurrentSession, useDiscoverSession } from './discover-session'

export type DiscoverSaveTarget = DiscoverItem | Pick<DiscoverLatestCard, 'id' | 'title' | 'saved'>

function saveKey(item: DiscoverSaveTarget) {
  return 'workKey' in item ? `book:${item.workKey}` : `list:${item.id}`
}

export function useDiscoverSaveToggle() {
  const session = useDiscoverSession()

  function isSaved(item: DiscoverSaveTarget) {
    return session.value?.saved.get(saveKey(item)) ?? item.saved === true
  }

  function isSaving(item: DiscoverSaveTarget) {
    return !session.value || session.value.saving.has(saveKey(item))
  }

  async function toggle(item: DiscoverSaveTarget) {
    const current = session.value
    if (!current || isSaving(item)) return
    const key = saveKey(item)
    const previous = current.saved.get(key)
    const next = !isSaved(item)
    current.saved.set(key, next)
    current.saving.add(key)
    try {
      if ('workKey' in item) {
        if (next) {
          const workKey = await saveDiscoverBook(item)
          current.savedBookKeys.set(item.workKey, workKey)
          current.saved.set(`book:${workKey}`, true)
        } else {
          const workKey = current.savedBookKeys.get(item.workKey) ?? item.workKey
          await unsaveDiscoverBook(workKey)
          current.saved.set(`book:${workKey}`, false)
          for (const [alias, canonical] of current.savedBookKeys) {
            if (canonical === workKey) current.saved.set(`book:${alias}`, false)
          }
        }
      } else {
        await setDiscoverListSaved(item.id, next)
      }
      current.savedRevision.value += 1
    } catch {
      if (previous === undefined) current.saved.delete(key)
      else current.saved.set(key, previous)
      if (isCurrentSession(current)) toast.error(i18n.global.t('recommendations.saved.changeFailed'))
    } finally {
      current.saving.delete(key)
    }
  }

  return { isSaved, isSaving, toggle }
}

export function useDiscoverSaved(active: MaybeRefOrGetter<boolean>, page: MaybeRefOrGetter<number>, books = true) {
  const session = useDiscoverSession()
  const answer = shallowRef<DiscoverSavedResponse | null>(null)
  const error = shallowRef(false)
  const loading = shallowRef(false)
  const revision = shallowRef(0)

  function refresh() {
    revision.value += 1
  }

  watch(
    session,
    () => {
      answer.value = null
      error.value = false
      loading.value = false
    },
    { flush: 'sync' },
  )

  watch(
    [() => toValue(active), () => toValue(page), session, revision, () => session.value?.savedRevision.value],
    async ([enabled, value, owner], _, onCleanup) => {
      if (!enabled || !owner) {
        loading.value = false
        return
      }
      let current = true
      onCleanup(() => {
        current = false
      })
      if (answer.value?.page !== value) answer.value = null
      loading.value = true
      error.value = false
      try {
        const result = await fetchDiscoverSaved(value, books)
        if (current && isCurrentSession(owner)) answer.value = result
      } catch {
        if (current && isCurrentSession(owner)) error.value = true
      } finally {
        if (current && isCurrentSession(owner)) loading.value = false
      }
    },
    { immediate: true },
  )

  return { answer, loading, error, refresh }
}
