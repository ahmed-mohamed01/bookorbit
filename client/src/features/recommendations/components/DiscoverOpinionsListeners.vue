<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { ExternalLink } from '@lucide/vue'
import type { DiscoverReaderReview } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { formatDate } from '@/i18n/formatters'

// Short bodies fit in four lines on any width, so they get no toggle.
const LONG_BODY = 220
// Enough to judge the book at a glance; the rest, up to the server's fifteen, waits behind a button.
const FIRST_SHOWN = 6

type Filter = 'all' | DiscoverReaderReview['kind']

const props = defineProps<{ reviews: DiscoverReaderReview[]; audibleUrl: string | null; openReviews: ReadonlySet<number> }>()
const emit = defineEmits<{ toggleReview: [index: number] }>()
const { t } = useI18n()
const contentId = useId()
const filter = shallowRef<Filter>('all')
const showAll = shallowRef(false)

const filters = computed(() => {
  const kinds = new Set(props.reviews.map((review) => review.kind))
  // A filter that could only repeat the whole list is left out.
  if (kinds.size < 2) return []
  return (['all', 'helpful', 'critical'] as const).map((value) => ({
    value,
    label: t(
      value === 'all'
        ? 'recommendations.sentiment.all'
        : value === 'helpful'
          ? 'recommendations.opinions.helpful'
          : 'recommendations.opinions.critical',
    ),
  }))
})
const pool = computed(() =>
  props.reviews.flatMap((review, index) => (filter.value === 'all' || review.kind === filter.value ? [{ review, index }] : [])),
)
const hidden = computed(() => Math.max(0, pool.value.length - FIRST_SHOWN))
const cards = computed(() =>
  (showAll.value ? pool.value : pool.value.slice(0, FIRST_SHOWN)).map(({ review, index }) => {
    const date = Number.isNaN(Date.parse(review.submittedAt))
      ? ''
      : formatDate(new Date(review.submittedAt), { month: 'short', year: 'numeric', timeZone: 'UTC' })
    const meta = [
      review.story === null ? '' : t('recommendations.opinions.story', { rating: review.story }),
      review.performance === null ? '' : t('recommendations.opinions.narration', { rating: review.performance }),
      date,
    ]
    return {
      review,
      index,
      meta: meta.filter(Boolean).join(' · '),
      long: review.body.length > LONG_BODY,
      // The filter already names both kinds; only the minority, critical reviews, needs a tag.
      tag: review.kind === 'critical' && filter.value === 'all' ? t('recommendations.opinions.critical') : '',
      bodyId: `${contentId}-review-${index}`,
    }
  }),
)

function pick(value: Filter) {
  filter.value = value
  showAll.value = false
}
</script>

<template>
  <section class="space-y-2">
    <h3 class="text-[13px] font-semibold text-muted-foreground">
      {{ t('recommendations.opinions.listenersHeading') }}
    </h3>
    <div
      v-if="filters.length"
      role="group"
      :aria-label="t('recommendations.sentiment.filter')"
      class="flex overflow-hidden rounded-md border border-border"
    >
      <button
        v-for="(option, index) in filters"
        :key="option.value"
        type="button"
        :aria-pressed="filter === option.value"
        class="min-h-11 min-w-0 flex-1 cursor-pointer px-2 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        :class="[
          index ? 'border-s border-border' : '',
          filter === option.value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
        ]"
        @click="pick(option.value)"
      >
        {{ option.label }}
      </button>
    </div>
    <article v-for="card in cards" :key="card.index" class="flex flex-col gap-2 rounded-md border border-border px-3 py-3">
      <div class="flex items-center justify-between gap-2">
        <PersonalRatingStars :rating="card.review.rating" :size="14" />
        <span v-if="card.tag" class="text-xs text-warning">{{ card.tag }}</span>
      </div>
      <h4 class="text-sm leading-snug font-semibold wrap-anywhere">{{ card.review.title }}</h4>
      <p
        :id="card.bodyId"
        class="text-sm leading-normal wrap-anywhere whitespace-pre-line text-foreground"
        :class="{ 'line-clamp-4': card.long && !openReviews.has(card.index) }"
      >
        {{ card.review.body }}
      </p>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-muted-foreground">{{ card.meta }}</span>
        <button
          v-if="card.long"
          type="button"
          class="min-h-11 min-w-11 cursor-pointer rounded-sm px-1 text-[13px] font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :aria-expanded="openReviews.has(card.index)"
          :aria-controls="card.bodyId"
          @click="emit('toggleReview', card.index)"
        >
          {{ t(openReviews.has(card.index) ? 'recommendations.opinions.less' : 'recommendations.opinions.more') }}
        </button>
      </div>
    </article>
    <button
      v-if="hidden"
      type="button"
      class="min-h-11 w-full cursor-pointer rounded-md border border-border px-3 text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      @click="showAll = !showAll"
    >
      {{ showAll ? t('recommendations.sentiment.fewerReviews') : t('recommendations.sentiment.moreReviews', { count: hidden }) }}
    </button>
    <a
      v-if="audibleUrl"
      :href="audibleUrl"
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex min-h-11 items-center gap-1 rounded-sm text-[13px] font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {{ t('recommendations.opinions.allAudible') }}
      <ExternalLink :size="14" aria-hidden="true" />
    </a>
  </section>
</template>
