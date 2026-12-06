import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ForkStoryGuideCut, ForkStoryGuidePayload, StoryGuideStatus } from '@bookorbit/types'
import { getStoryGuideStatus } from '@/features/story-guide/api/story-guide.api'
import { fetchStoryGuide, fetchStoryRecap } from '../api/story-guide-content.api'
import { buildStoryGuideView } from '../lib/story-guide-view'

export function useReaderStoryGuide(bookId: () => number, saveProgress: () => unknown) {
  const { t } = useI18n()
  const status = shallowRef<StoryGuideStatus | null>(null)
  const guide = shallowRef<{ fileId: number; payload: ForkStoryGuidePayload } | null>(null)
  const cut = shallowRef<ForkStoryGuideCut | null>(null)
  const loading = ref(false)
  const error = ref(false)
  let statusRequest: AbortController | undefined
  let request: AbortController | undefined

  const available = computed(() => !!status.value?.guide && status.value.fileId != null)
  const guideFileId = computed(() => status.value?.fileId)
  const position = computed(() => guide.value?.payload.series?.position)
  const view = computed(() => guide.value && buildStoryGuideView(guide.value.payload, cut.value, t('book.detail.storyGuideTab.opening')))

  let statusLoad: Promise<void> = Promise.resolve()

  function loadStatus() {
    statusRequest?.abort()
    const controller = (statusRequest = new AbortController())
    const id = bookId()
    return (statusLoad = (async () => {
      try {
        const result = await getStoryGuideStatus(id, null, null)
        if (controller.signal.aborted) return
        status.value = result.kind === 'fresh' ? result.status : null
      } catch {
        if (!controller.signal.aborted) status.value = null
      }
    })())
  }

  async function refresh() {
    request?.abort()
    const controller = (request = new AbortController())
    loading.value = true
    error.value = false
    try {
      await statusLoad
      if (controller.signal.aborted) return
      if (!status.value?.guide) await loadStatus()
      const fileId = status.value?.fileId
      if (controller.signal.aborted || fileId == null || !status.value?.guide) return
      await saveProgress()
      const [payload, recap] = await Promise.all([
        guide.value?.fileId === fileId ? guide.value.payload : fetchStoryGuide(fileId, controller.signal),
        fetchStoryRecap(fileId, false, controller.signal),
      ])
      if (controller.signal.aborted) return
      guide.value = { fileId, payload }
      cut.value = recap.cut
    } catch {
      if (!controller.signal.aborted) error.value = true
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }

  watch(
    bookId,
    () => {
      request?.abort()
      loading.value = false
      error.value = false
      status.value = null
      guide.value = null
      cut.value = null
      void loadStatus()
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    statusRequest?.abort()
    request?.abort()
  })

  return { available, status, guideFileId, view, position, loading, error, refresh }
}
