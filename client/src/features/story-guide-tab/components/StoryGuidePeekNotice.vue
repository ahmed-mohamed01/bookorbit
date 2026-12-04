<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowLeft, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { isStoryGuideRoute, storyGuidePeekNotice, storyGuideRoute } from '../lib/story-guide-peek'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const notice = computed(() => storyGuidePeekNotice(route.query))
const back = computed(() => notice.value && storyGuideRoute(notice.value.guideBookId))
const backHref = computed(() => back.value && router.resolve(back.value).href)
const message = computed(() =>
  notice.value?.precision === 'chapter'
    ? t('book.detail.storyGuideTab.peek.noticeChapterStart', { place: notice.value.place })
    : t('book.detail.storyGuideTab.peek.notice', { place: notice.value?.place ?? '' }),
)
const dismissed = ref(false)

function handleDismiss() {
  dismissed.value = true
}

/** Returns to the guide entry the reader came from, so the system back gesture does not reopen the reader. */
function handleBack(event: MouseEvent) {
  if (!notice.value || !back.value || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const previous = router.options.history.state.back
  if (typeof previous === 'string' && isStoryGuideRoute(router.resolve(previous), notice.value.guideBookId)) router.back()
  else void router.push(back.value)
}
</script>

<template>
  <div
    v-if="notice && backHref && !dismissed"
    class="pointer-events-none absolute inset-x-0 top-12 z-[45] flex justify-center px-4 sm:top-14"
    data-testid="story-guide-peek-notice"
  >
    <div
      role="status"
      class="pointer-events-auto flex max-w-xl items-start gap-2 rounded-lg border border-primary/30 bg-background/95 px-3 py-2 text-xs text-foreground shadow-md backdrop-blur-md sm:items-center"
    >
      <p class="min-w-0 flex-1">
        {{ message }}
        <a
          :href="backHref"
          class="ms-1 inline-flex items-center gap-1 whitespace-nowrap rounded-sm font-semibold text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="story-guide-peek-back"
          @click="handleBack"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" />
          {{ t('book.detail.storyGuideTab.peek.back') }}
        </a>
      </p>
      <button
        type="button"
        class="-me-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('book.detail.storyGuideTab.peek.dismiss')"
        @click="handleDismiss"
      >
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
