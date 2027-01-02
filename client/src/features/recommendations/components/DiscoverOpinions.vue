<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessageSquare } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { isCriticSite } from '../composables/useCriticReviewRecheck'
import { criticLean, useDiscoverOpinions } from '../composables/useDiscoverOpinions'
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
  criticsPending,
  readersPending,
  readerReviews,
  siteReviews,
  siteRatings,
  reddit,
  alsoLiked,
  readers,
  criticTone: allCriticTone,
  summary,
  summarizing,
  loadSummary,
} = useDiscoverOpinions(
  () => props.book,
  () => props.active,
)

const criticRow = useTemplateRef<HTMLElement>('criticRow')
const criticHeading = useTemplateRef<HTMLElement>('criticHeading')
const keptRow = shallowRef(false)
const hidden = shallowRef(new Set<string>())
const shownCritics = computed(() => critics.value.filter(({ url }) => !hidden.value.has(url)))
const shownNotice = shallowRef(false)
const showCriticRow = computed(() => criticsPending.value || hidden.value.size > 0 || keptRow.value)
const criticTone = computed(() => {
  const counts = allCriticTone.value?.counts
  if (!counts || !hidden.value.size) return allCriticTone.value
  const visible = { ...counts }
  for (const review of critics.value) {
    if (review.tone && hidden.value.has(review.url)) visible[review.tone] = Math.max(0, visible[review.tone] - 1)
  }
  const lean = criticLean(visible)
  return lean ? { counts: visible, lean, total: visible.positive + visible.mixed + visible.negative } : null
})
const criticStatus = computed(() => {
  if (criticsPending.value) return 'criticsLooking'
  const complete = answer.value?.criticReviewsComplete
  if (shownCritics.value.some(({ source }) => isCriticSite(source))) return complete ? 'criticsNoOther' : 'criticsNoOtherYet'
  return complete ? 'criticsNone' : 'criticsNoneYet'
})

function belowViewport(row: HTMLElement): boolean {
  let bottom = window.innerHeight
  let ancestor = row.parentElement
  while (ancestor) {
    if (/auto|scroll/.test(window.getComputedStyle(ancestor).overflowY)) bottom = Math.min(bottom, ancestor.getBoundingClientRect().bottom)
    ancestor = ancestor.parentElement
  }
  return row.getBoundingClientRect().top >= bottom
}

watch(
  [critics, criticsPending, () => props.book.workKey],
  ([reviews, pending, key], [before, wasPending, oldKey]) => {
    if (key !== oldKey) {
      keptRow.value = pending
      hidden.value = new Set()
      shownNotice.value = false
      return
    }
    if (pending || wasPending) keptRow.value = true
    const row = criticRow.value
    const previous = new Set(before?.map(({ url }) => url))
    const fresh = reviews.filter(({ url }) => !previous.has(url))
    const arrivals = new Set(reviews.filter(({ url }) => hidden.value.has(url)).map(({ url }) => url))
    if (keptRow.value && row && !belowViewport(row)) for (const { url } of fresh) arrivals.add(url)
    else if (fresh.length && !pending) keptRow.value = false
    hidden.value = arrivals
  },
  { immediate: true },
)

async function handleShowCritics() {
  hidden.value = new Set()
  keptRow.value = criticsPending.value
  shownNotice.value = true
  await nextTick()
  criticHeading.value?.focus({ preventScroll: true })
}

const limited = computed(() => answer.value?.summaryState === 'limit')
const hasReviews = computed(
  () => readerReviews.value.length > 0 || siteReviews.value.length > 0 || siteRatings.value.length > 0 || reddit.value !== null,
)
// A rating that comes while reviews are on screen would put a line above them, so it waits for the next open.
const lateRatings = shallowRef<ReadonlySet<string>>(new Set())
watch([siteRatings, hasReviews], ([now], [before, hadReviews]) => {
  const known = new Set(before.map(({ source }) => source))
  const late = hadReviews ? now.flatMap(({ source }) => (known.has(source) && !lateRatings.value.has(source) ? [] : [source])) : []
  lateRatings.value = new Set(late)
})
const shownRatings = computed(() => siteRatings.value.filter(({ source }) => !lateRatings.value.has(source)))
const hasSummary = computed(() => Boolean(summary.value || summarizing.value || limited.value || audible.value || readers.value || criticTone.value))
const goodreadsLater = computed(() => Boolean(answer.value?.goodreadsLater) || answer.value?.goodreads === 'queued')
const goodreadsUnavailable = computed(() => answer.value?.goodreads === 'unavailable')
const empty = computed(() => !hasSummary.value && !hasReviews.value && !shownCritics.value.length && !showCriticRow.value && !alsoLiked.value.length)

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
      <p v-if="empty && readersPending" role="status" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.looking') }}</p>
      <p v-else-if="empty" class="text-[13px] text-muted-foreground">
        {{ t(goodreadsLater ? 'recommendations.opinions.goodreadsLater' : 'recommendations.opinions.none') }}
      </p>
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
          :critic-count="shownCritics.length"
        />
      </section>
      <section v-if="shownCritics.length || showCriticRow" class="space-y-1.5" data-opinions="critics">
        <h3 ref="criticHeading" tabindex="-1" class="text-[13px] leading-7 font-semibold text-primary">
          {{ t('recommendations.opinions.criticsHeading') }}
        </h3>
        <div v-if="shownCritics.length" class="divide-y divide-border rounded-lg border border-border bg-card">
          <DiscoverOpinionsCritic v-for="review in shownCritics" :key="review.url" :review="review" :pending="answer?.summaryState === 'deferred'" />
        </div>
        <div v-if="showCriticRow" ref="criticRow" data-critic-status class="flex h-11 items-center text-[13px] leading-tight text-muted-foreground">
          <template v-if="hidden.size">
            <span role="status" class="sr-only">{{ t('recommendations.opinions.criticsFound', { count: hidden.size }) }}</span>
            <Button type="button" size="sm" variant="outline" class="h-full" @click="handleShowCritics">
              {{ t('recommendations.opinions.criticsFound', { count: hidden.size }) }}
            </Button>
          </template>
          <span v-else role="status">{{ t(`recommendations.opinions.${criticStatus}`) }}</span>
        </div>
        <span v-if="shownNotice" role="status" class="sr-only">{{ t('recommendations.opinions.criticsShown') }}</span>
      </section>
      <DiscoverOpinionsReviews
        v-if="hasReviews"
        data-opinions="reviews"
        :reviews="readerReviews"
        :site-reviews="siteReviews"
        :site-ratings="shownRatings"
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
