<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ExternalLink } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { formatCompactNumber, formatDate } from '@/i18n/formatters'
import { useDiscoverOpinions } from '../composables/useDiscoverOpinions'
import DiscoverOpinionsListeners from './DiscoverOpinionsListeners.vue'
import DiscoverOpinionsSentiment from './DiscoverOpinionsSentiment.vue'

const TONE_CLASSES = { positive: 'text-success', mixed: 'text-muted-foreground', negative: 'text-destructive' } as const

const props = defineProps<{ book: DiscoverItem }>()
const { t } = useI18n()
const { answer, loading, audible, critics, readerReviews, readers, criticTone, summary, summarizing, loadSummary } = useDiscoverOpinions(
  () => props.book,
)
// Open from the start (owner request), so the reviews show without a tap; the reader can still close it.
const expanded = shallowRef(true)
// The row is always drawn, at one height, so nothing arrives late or shifts the details below it.
const hasContent = computed(() => Boolean(summary.value || critics.value.length || readerReviews.value.length))
const limited = computed(() => answer.value?.summaryState === 'limit')
const contentId = useId()
// Kept here, outside the expanded content, so an opened review stays open when the block is closed and opened again.
const openReviews = shallowRef<ReadonlySet<number>>(new Set())
const summaryNote = computed(() => {
  if (!summary.value) return ''
  const { audibleReviews, criticReviews } = summary.value
  const audible = audibleReviews ? t('recommendations.opinions.audibleReviews', { count: audibleReviews }) : ''
  const critic = criticReviews ? t('recommendations.opinions.criticReviews', { count: criticReviews }) : ''
  if (audible && critic) return t('recommendations.opinions.summaryNoteBoth', { audible, critic })
  const source = audible || critic
  return source ? t('recommendations.opinions.summaryNote', { source }) : ''
})
// What is inside, so the closed row says whether opening it is worth it. Looking while loading, "none" when nothing came.
const ratingCount = computed(() => readers.value?.count ?? audible.value?.count ?? 0)
const contents = computed(() => {
  if (loading.value) return t('recommendations.opinions.looking')
  const parts = [
    summary.value ? t('recommendations.opinions.contentsSummary') : '',
    // The same count as the header's Listeners line, named as ratings so it is not read as written reviews.
    ratingCount.value
      ? t('recommendations.opinions.contentsRatings', { count: ratingCount.value, shown: formatCompactNumber(ratingCount.value) })
      : '',
    critics.value.length ? t('recommendations.opinions.contentsCritics', { count: critics.value.length }) : '',
    readerReviews.value.length ? t('recommendations.opinions.contentsReviews', { count: readerReviews.value.length }) : '',
  ]
  const line = parts.filter(Boolean).join(' · ')
  if (line) return line
  return t(limited.value ? 'recommendations.opinions.limit' : 'recommendations.opinions.none')
})
const criticCards = computed(() =>
  critics.value.map((review) => {
    const year = new Date(review.publishedAt).getUTCFullYear()
    const isNpr = review.source === 'npr'
    const date = Number.isNaN(year)
      ? ''
      : formatDate(new Date(review.publishedAt), isNpr ? { year: 'numeric', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' })
    return {
      review,
      date,
      source: t(isNpr ? 'recommendations.opinions.npr' : 'recommendations.opinions.guardian'),
      text: review.excerpt?.trim() || review.title,
      byline: review.byline?.trim() ? t('recommendations.opinions.by', { name: review.byline.trim() }) : '',
      action: t('recommendations.opinions.readReview'),
      tone: review.tone ? { label: t(`recommendations.sentiment.tones.${review.tone}`), class: TONE_CLASSES[review.tone] } : null,
    }
  }),
)

// Open while the answer is loading or already saved: ask for the summary once the answer says it can be written.
watch(
  () => answer.value?.summaryState,
  (state) => {
    if (expanded.value && state === 'deferred') loadSummary()
  },
  { immediate: true },
)

function toggleOpinions() {
  expanded.value = !expanded.value
  if (expanded.value) loadSummary()
}

function toggleReview(index: number) {
  const next = new Set(openReviews.value)
  if (!next.delete(index)) next.add(index)
  openReviews.value = next
}
</script>

<template>
  <div class="mt-5 rounded-lg border border-border bg-card">
    <button
      type="button"
      class="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :aria-expanded="expanded"
      :aria-controls="contentId"
      @click="toggleOpinions"
    >
      <span class="min-w-0">
        <span class="block text-sm font-semibold">{{ t('recommendations.opinions.title') }}</span>
        <span class="block text-xs text-muted-foreground" :class="{ invisible: expanded }" :aria-hidden="expanded ? 'true' : undefined">{{
          contents
        }}</span>
      </span>
      <ChevronDown :size="16" class="shrink-0 text-muted-foreground" :class="{ 'rotate-180': expanded }" aria-hidden="true" />
    </button>
    <div v-show="expanded" :id="contentId" class="space-y-3 px-3 pt-1 pb-3">
      <template v-if="expanded">
        <p v-if="loading" role="status" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.looking') }}</p>
        <template v-else-if="answer">
          <DiscoverOpinionsSentiment
            :audible="audible"
            :readers="readers"
            :critic-tone="criticTone?.counts ?? null"
            :critic-count="critics.length"
            :pending="summarizing && !criticTone"
          />
          <p v-if="summarizing" role="status" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.summarizing') }}</p>
          <template v-else-if="summary">
            <ul class="list-disc space-y-1 ps-4 text-sm">
              <li v-for="(point, index) in summary.points" :key="index" class="wrap-anywhere">{{ point }}</li>
            </ul>
            <a
              v-if="summaryNote && audible && summary.audibleReviews"
              :href="audible.url"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-block rounded-sm text-xs text-muted-foreground underline decoration-muted-foreground/40 underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >{{ summaryNote }}</a
            >
            <p v-else-if="summaryNote" class="text-xs text-muted-foreground">{{ summaryNote }}</p>
          </template>
          <p v-if="answer?.summaryState === 'limit'" class="text-xs text-muted-foreground">{{ t('recommendations.opinions.limit') }}</p>
          <section v-if="criticCards.length" class="space-y-2">
            <h3 class="text-[13px] font-semibold text-muted-foreground">
              {{ t('recommendations.opinions.criticsHeading') }}
            </h3>
            <a
              v-for="card in criticCards"
              :key="card.review.url"
              :href="card.review.url"
              target="_blank"
              rel="noopener noreferrer"
              class="flex min-h-11 flex-col gap-1.5 rounded-md border border-border px-3 py-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="text-[13px] font-semibold">{{ card.source }}</span>
                <!-- The tone shares the source line so a label arriving with the summary adds no height. -->
                <span class="flex shrink-0 items-baseline gap-2">
                  <span v-if="card.tone" data-tone class="text-xs font-semibold" :class="card.tone.class">{{ card.tone.label }}</span>
                  <span v-if="card.date" class="text-xs text-muted-foreground">{{ card.date }}</span>
                </span>
              </span>
              <PersonalRatingStars v-if="card.review.stars !== null" :rating="card.review.stars" :size="11" class="shrink-0" />
              <span class="line-clamp-3 text-sm leading-normal wrap-anywhere text-foreground">{{ card.text }}</span>
              <span v-if="card.byline" class="text-xs text-muted-foreground">{{ card.byline }}</span>
              <span class="inline-flex items-center gap-1 text-[13px] font-medium text-primary">
                {{ card.action }}
                <ExternalLink :size="14" aria-hidden="true" />
              </span>
            </a>
          </section>
          <DiscoverOpinionsListeners
            v-if="readerReviews.length"
            :reviews="readerReviews"
            :audible-url="audible?.url ?? null"
            :open-reviews="openReviews"
            @toggle-review="toggleReview"
          />
          <p v-if="!summarizing && !hasContent && !limited" class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.none') }}</p>
        </template>
        <p v-else class="text-[13px] text-muted-foreground">{{ t('recommendations.opinions.none') }}</p>
      </template>
    </div>
  </div>
</template>
