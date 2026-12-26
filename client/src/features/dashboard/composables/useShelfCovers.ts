import { computed, ref } from 'vue'
import {
  DASHBOARD_SHELF_COVERS,
  getBookMediaKind,
  isContentBookFile,
  type BookCard,
  type ConcreteBookMediaKind,
  type DashboardShelfCovers,
} from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'

const STORAGE_KEY = 'bookorbit:dashboard:shelf-covers'

export const DEFAULT_SHELF_COVERS: DashboardShelfCovers = 'library'

function normalizeShelfCovers(value: unknown): DashboardShelfCovers {
  return DASHBOARD_SHELF_COVERS.find((covers) => covers === value) ?? DEFAULT_SHELF_COVERS
}

function loadLocal(): DashboardShelfCovers {
  try {
    return normalizeShelfCovers(localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_SHELF_COVERS
  }
}

const local = ref<DashboardShelfCovers>(loadLocal())

/** The covers shelves show. Kept with the account while the shelves are, and in this browser otherwise. */
export function useShelfCovers() {
  const { user } = useAuth()
  const { isDemoRestrictedAccount } = usePermissions()
  const synced = computed(() => normalizeShelfCovers(user.value?.settings?.dashboardShelfCovers))
  const isSynced = computed(() => !isDemoRestrictedAccount.value && user.value?.settings?.dashboardShelfConfig?.syncAcrossSessions === true)
  const shelfCovers = computed(() => (isSynced.value ? synced.value : local.value))

  /** The medium whose cover a shelf shows for this book, or null where the book keeps its own: only one with both formats has a choice. */
  function coverKindOf(book: Pick<BookCard, 'files'>): ConcreteBookMediaKind | null {
    if (shelfCovers.value === 'library') return null
    const kinds = new Set(book.files.filter(isContentBookFile).map((file) => getBookMediaKind(file.format)))
    return kinds.has('audiobook') && kinds.has('ebook') ? shelfCovers.value : null
  }

  async function saveShelfCovers(covers: DashboardShelfCovers, sync: boolean) {
    if (!sync || isDemoRestrictedAccount.value) {
      localStorage.setItem(STORAGE_KEY, covers)
      local.value = covers
      return
    }
    const currentUser = user.value
    if (!currentUser) throw new Error('Sign in to sync dashboard shelves')
    if (synced.value === covers) return
    const response = await api('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { dashboardShelfCovers: covers } }),
    })
    if (!response.ok) throw new Error(`Failed to save dashboard shelf covers: ${response.status}`)
    // The caller goes on to save the rest of the page, which must not land on another account.
    if (user.value?.id !== currentUser.id) throw new Error('The signed-in account changed while saving')
    user.value = { ...user.value, settings: { ...user.value.settings, dashboardShelfCovers: covers } }
  }

  return { shelfCovers, coverKindOf, saveShelfCovers }
}
