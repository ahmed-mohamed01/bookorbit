import { computed, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type { DiscoverTaste } from '@bookorbit/types'
import { toast } from 'vue-sonner'
import { useI18n } from 'vue-i18n'
import { fetchMyReviews, fetchTasteRanking, fetchTastes, markMyReviewsShown, saveMyReviews, saveTasteVisibility } from '../api/tastes'
import { isCurrentSession, type DiscoverSession } from './discover-session'

export function tasteIdForRow(rowId: string): string | undefined {
  const prefix = 'taste:'
  return rowId.startsWith(prefix) ? rowId.slice(prefix.length) || undefined : undefined
}

export function useDiscoverTastes(
  session: MaybeRefOrGetter<DiscoverSession | null>,
  active: MaybeRefOrGetter<boolean>,
  canManageRanking: MaybeRefOrGetter<boolean>,
) {
  const { t } = useI18n()
  const list = shallowRef<DiscoverTaste[]>([])
  const tastesAvailable = shallowRef(false)
  // Null when the preference could not be read.
  const reviews = shallowRef<boolean | null>(null)
  const reviewsOffered = shallowRef(false)
  const reviewsBusy = shallowRef(false)
  // The notice that notes are sent stays until the reader answers it or leaves the page.
  const reviewsNotice = shallowRef(false)
  let noticeClosed = false
  let noticeMarked = false
  const changed = (id: string) => toValue(session)?.tasteHidden.get(id)
  const saving = (id: string) => toValue(session)?.tasteSaving.has(id) === true
  const pending = computed<ReadonlySet<string>>(() => toValue(session)?.tasteSaving ?? new Set())
  // Settled when a visit starts, so the place held for the switches does not move during it.
  const reserving = shallowRef(true)
  // False while a list is on its way, when a mark may be older than what another tab saved.
  const settled = shallowRef(false)

  watch(
    () => toValue(session),
    () => {
      list.value = []
      tastesAvailable.value = false
      reviews.value = null
      reviewsOffered.value = false
      reviewsBusy.value = false
      leaveReviewsNotice()
      noticeMarked = false
    },
    { flush: 'sync' },
  )

  watch(
    [() => toValue(session), () => toValue(active)],
    ([owner, on]) => {
      if (on) reserving.value = !owner?.noPicks.value
    },
    { immediate: true },
  )

  watch(
    [() => toValue(session), () => toValue(active), () => toValue(canManageRanking)],
    async ([owner, on, admin], _, onCleanup) => {
      if (!owner || !on) return
      let stale = false
      onCleanup(() => {
        stale = true
      })
      settled.value = false
      const saves = owner.tasteSaves.value
      const saving = new Set(owner.tasteSaving)
      const [answer, ranking, preference] = await Promise.all([
        fetchTastes().catch(() => null),
        admin ? fetchTasteRanking().catch(() => null) : null,
        fetchMyReviews().catch(() => null),
      ])
      if (stale || !isCurrentSession(owner)) return
      list.value = answer?.tastes ?? []
      // A fresh list is newer than any mark, except one saved while it was on its way.
      if (answer && saves === owner.tasteSaves.value) {
        for (const id of owner.tasteHidden.keys()) {
          if (!saving.has(id) && !owner.tasteSaving.has(id)) owner.tasteHidden.delete(id)
        }
      }
      settled.value = true
      tastesAvailable.value = admin ? ranking?.enabled === true : list.value.length > 0
      // A failed read says nothing about what there is to offer.
      if (answer && preference && (ranking || !admin)) owner.noPicks.value = !tastesAvailable.value && !preference.available
      if (!preference || reviewsBusy.value) return
      reviewsOffered.value = preference.available
      reviews.value = preference.enabled
      if (preference.available && preference.shown === false && !noticeClosed) reviewsNotice.value = true
    },
    { immediate: true },
  )

  const tastes = computed(() => list.value.map((taste) => ({ ...taste, hidden: changed(taste.id) ?? taste.hidden })))

  // The review switch is for every reader whose notes may be sent, tastes or none.
  const available = computed(() => tastesAvailable.value || reviewsOffered.value)
  const reserved = computed(() => reserving.value && !available.value)
  // Undefined while the reader has no switch; null keeps the notice that it could not be read.
  const reviewSwitch = computed(() => (reviewsOffered.value || reviews.value === null ? reviews.value : undefined))

  function rowHidden(rowId: string) {
    const id = tasteIdForRow(rowId)
    return id !== undefined && (changed(id) ?? list.value.find((taste) => taste.id === id)?.hidden ?? false)
  }

  /** Hidden as the server has it, not only while it is being saved. */
  function rowSavedHidden(rowId: string) {
    return settled.value && rowHidden(rowId) && !saving(tasteIdForRow(rowId)!)
  }

  async function toggleReviews() {
    const owner = toValue(session)
    if (!owner || reviews.value === null || reviewsBusy.value) return
    const before = reviews.value
    reviews.value = !before
    reviewsBusy.value = true
    try {
      const saved = await saveMyReviews(!before)
      if (isCurrentSession(owner)) reviews.value = saved.enabled
    } catch {
      if (isCurrentSession(owner)) {
        reviews.value = before
        toast.error(t('recommendations.browse.saveError'))
      }
    } finally {
      if (isCurrentSession(owner)) reviewsBusy.value = false
    }
  }

  async function markReviewsNoticeShown() {
    const owner = toValue(session)
    if (!owner || noticeMarked) return
    noticeMarked = true
    try {
      await markMyReviewsShown()
    } catch {
      if (isCurrentSession(owner)) noticeMarked = false
    }
  }

  function closeReviewsNotice() {
    noticeClosed = true
    reviewsNotice.value = false
  }

  function acceptReviewsNotice() {
    void markReviewsNoticeShown()
    closeReviewsNotice()
  }

  async function declineReviewsNotice() {
    if (reviews.value !== false) await toggleReviews()
    if (reviews.value === false) closeReviewsNotice()
  }

  function leaveReviewsNotice() {
    noticeClosed = false
    reviewsNotice.value = false
  }

  async function setHidden(id: string, hidden: boolean, errorKey: string) {
    const owner = toValue(session)
    if (!owner || owner.tasteSaving.has(id)) return false
    const before = owner.tasteHidden.get(id)
    owner.tasteHidden.set(id, hidden)
    owner.tasteSaving.add(id)
    owner.tasteSaves.value += 1
    try {
      const saved = await saveTasteVisibility(id, hidden)
      if (!isCurrentSession(owner)) return false
      owner.tasteHidden.set(id, saved.hidden)
      if (!saved.hidden) owner.tasteShown.value += 1
      return true
    } catch {
      if (!isCurrentSession(owner)) return false
      if (before === undefined) owner.tasteHidden.delete(id)
      else owner.tasteHidden.set(id, before)
      toast.error(t(errorKey))
      return false
    } finally {
      if (isCurrentSession(owner)) owner.tasteSaving.delete(id)
    }
  }

  function toggleTaste(id: string) {
    const taste = tastes.value.find((entry) => entry.id === id)
    if (taste) void setHidden(id, !taste.hidden, 'recommendations.browse.saveError')
  }

  async function hideRow(rowId: string) {
    const owner = toValue(session)
    const id = tasteIdForRow(rowId)
    if (!owner || !id || rowHidden(rowId)) return
    const write = setHidden(id, true, 'recommendations.browse.saveError')
    const notice = toast(t('recommendations.taste.hidden'), {
      action: {
        label: t('recommendations.undo'),
        onClick: async () => {
          // Not this page's list, which may be older than the save.
          if ((await write) && isCurrentSession(owner) && owner.tasteHidden.get(id) !== false) {
            await setHidden(id, false, 'recommendations.taste.restoreError')
          }
        },
      },
    })
    if (!(await write)) toast.dismiss(notice)
  }

  return {
    available,
    reserved,
    tastes,
    reviews: reviewSwitch,
    reviewsBusy,
    pending,
    rowHidden,
    rowSavedHidden,
    toggleReviews,
    toggleTaste,
    hideRow,
    reviewsNotice,
    markReviewsNoticeShown,
    acceptReviewsNotice,
    declineReviewsNotice,
    leaveReviewsNotice,
  }
}
