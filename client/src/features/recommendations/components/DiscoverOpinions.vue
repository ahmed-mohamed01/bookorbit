<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessageSquare } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { useDiscoverOpinions } from '../composables/useDiscoverOpinions'
import DiscoverAlsoLiked from './DiscoverAlsoLiked.vue'
import DiscoverOpinionsCritic from './DiscoverOpinionsCritic.vue'
import DiscoverOpinionsReviews from './DiscoverOpinionsReviews.vue'
import DiscoverOpinionsSummary from './DiscoverOpinionsSummary.vue'

const props = defineProps<{
  book: DiscoverItem
  /** On show, not under another book: an AI summary is asked for only then, and only when the sources say it was put off. */
  active: boolean
}>()
const emit = defineEmits<{ open: [book: DiscoverItem] }>()
const { t } = useI18n()
const {
  answer,
  loading,
  failed,
  retry,
  audible,
  critics,
  readerReviews,
  siteReviews,
  siteRatings,
  reddit,
  alsoLiked,
  readers,
  criticTone,
  summary,
  summarizing,
  loadSummary,
} = useDiscoverOpinions(() => props.book)

const limited = computed(() => answer.value?.summaryState === 'limit')
const hasReviews = computed(
  () => readerReviews.value.length > 0 || siteReviews.value.length > 0 || siteRatings.value.length > 0 || reddit.value !== null,
)
const hasSummary = computed(() => Boolean(summary.value || summarizing.value || limited.value || audible.value || readers.value || criticTone.value))
const goodreadsUnavailable = computed(() => answer.value?.goodreads === 'unavailable')
const empty = computed(() => !hasSummary.value && !hasReviews.value && !critics.value.length && !alsoLiked.value.length)

watch(
  [() => props.active, () => answer.value?.summaryState],
  ([active, state]) => {
    if (active && state === 'deferred') loadSummary()
  },
  { immediate: true },
)

// The Retry button stays while it asks again, so the focus has somewhere to be.
const root = useTemplateRef<HTMLElement>('root')
const retrying = shallowRef(false)

function handleRetry() {
  if (retrying.value) return
  retrying.value = true
  retry()
}

watch(loading, async (busy) => {
  if (busy || !retrying.value) return
  const held = root.value?.contains(document.activeElement)
  retrying.value = false
  if (failed.value || !held) return
  await nextTick()
  root.value?.focus({ preventScroll: true })
})

function openBook(book: DiscoverItem) {
  emit('open', book)
}
</script>

<template>
  <div ref="root" tabindex="-1" class="space-y-4.5 outline-none" data-discover-opinions>
    <p v-if="loading && !retrying" role="status" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.looking') }}</p>
    <div v-else-if="failed || retrying" role="alert" class="flex flex-wrap items-center gap-3">
      <p class="text-[13px] text-muted-foreground">{{ t(retrying ? 'recommendations.opinions.looking' : 'recommendations.opinions.failed') }}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="text-xs aria-disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
        :aria-disabled="retrying || undefined"
        @click="handleRetry"
        >{{ t('common.retry') }}</Button
      >
    </div>
    <template v-else>
      <p v-if="empty" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.none') }}</p>
      <section v-if="hasSummary" class="space-y-1.5" data-opinions="summary">
        <h3 class="text-[13px] leading-7 font-semibold text-primary">
          {{ t(summary || summarizing || limited ? 'recommendations.opinions.summaryHeading' : 'recommendations.opinions.title') }}
        </h3>
        <DiscoverOpinionsSummary
          :summary="summary"
          :pending="summarizing"
          :limited="limited"
          :audible="audible"
          :readers="readers"
          :critic-tone="criticTone?.counts ?? null"
          :critic-count="critics.length"
        />
      </section>
      <section v-if="critics.length" class="space-y-1.5" data-opinions="critics">
        <h3 class="text-[13px] leading-7 font-semibold text-primary">{{ t('recommendations.opinions.criticsHeading') }}</h3>
        <div class="divide-y divide-border rounded-lg border border-border bg-card">
          <DiscoverOpinionsCritic v-for="review in critics" :key="review.url" :review="review" :pending="answer?.summaryState === 'deferred'" />
        </div>
      </section>
      <DiscoverOpinionsReviews
        v-if="hasReviews"
        data-opinions="reviews"
        :reviews="readerReviews"
        :site-reviews="siteReviews"
        :site-ratings="siteRatings"
        :audible-rating="audible?.rating ?? null"
        :reddit="reddit"
        :pending="summarizing"
        @open="openBook"
      />
      <p v-if="goodreadsUnavailable" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.goodreadsUnavailable') }}</p>
      <section v-if="!reddit && alsoLiked.length" class="space-y-1.5" data-opinions="also-liked">
        <h3 class="text-[13px] leading-7 font-semibold text-primary">{{ t('recommendations.opinions.alsoLiked') }}</h3>
        <article class="space-y-2.5 rounded-lg border border-border bg-card px-3.5 pt-3 pb-1">
          <h4 class="flex items-center gap-2 text-[15px] leading-snug font-bold">
            <MessageSquare :size="16" class="shrink-0 text-primary" aria-hidden="true" />{{ t('recommendations.opinions.sources.reddit') }}
          </h4>
          <DiscoverAlsoLiked :books="alsoLiked" @open="openBook" />
        </article>
      </section>
    </template>
  </div>
</template>
