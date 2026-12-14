<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Headphones, Newspaper } from '@lucide/vue'
import type { DiscoverReaderSentiment, DiscoverTone } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { formatCompactNumber, formatNumber, formatPercent } from '@/i18n/formatters'
import { opinionsHeader, TONES, type ToneCounts } from '../lib/discover-opinions-header'

const props = defineProps<{
  /** Audible's average out of five and how many rated, when it sent them. */
  audible: { rating: number; count: number } | null
  readers: DiscoverReaderSentiment | null
  criticTone: ToneCounts | null
  criticCount: number
  /** The summary is labelling the critic reviews: say so on their line until the tones arrive. */
  pending: boolean
}>()
const { t } = useI18n()

// Theme shades with light and dark values; the only colours in the block that carry meaning.
const BAR_CLASSES: Record<DiscoverTone, string> = { positive: 'bg-success', mixed: 'bg-warning', negative: 'bg-destructive' }

const oneDecimal = (value: number) => formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })

const header = computed(() =>
  opinionsHeader({
    rating: props.audible?.rating ?? null,
    ratingCount: props.audible?.count ?? null,
    readers: props.readers,
    criticTone: props.criticTone,
    criticCount: props.criticCount,
  }),
)

const view = computed(() => {
  const value = header.value
  if (!value) return null
  const percent = value.positivePercent === null ? '' : formatPercent(value.positivePercent / 100)
  // Exact, grouped numbers so the three parts visibly add up.
  const toneList = (counts: ToneCounts, skipZero: boolean) =>
    TONES.filter((tone) => !skipZero || counts[tone] > 0).map((tone) =>
      t(`discover.sentiment.toneCount.${tone}`, { shown: formatNumber(counts[tone]) }),
    )
  const listeners = value.listeners
  const critics = value.critics
  // Critics alone, still being labelled: the score row and bar are held at their final height so nothing moves when the tones land.
  const reserve = props.pending && value.total === 0 && !listeners && critics !== null
  return {
    reserve,
    // The average leads; with only critics the share positive takes its place.
    big: value.rating !== null ? oneDecimal(value.rating) : percent,
    stars: value.rating === null ? null : Math.round(value.rating * 2) / 2,
    bigLabel:
      value.rating !== null
        ? t('discover.sentiment.ratingLabel', { rating: oneDecimal(value.rating) })
        : percent && t('discover.sentiment.positiveShare', { percent }),
    side: value.total
      ? [
          value.rating !== null ? t('discover.sentiment.positiveShare', { percent }) : t('discover.sentiment.positiveWord'),
          value.ratings ? t('discover.sentiment.ratings', { count: value.ratings, shown: formatCompactNumber(value.ratings) }) : '',
          value.toned ? t('discover.sentiment.criticCount', { count: value.toned }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : '',
    bar: value.total ? TONES.map((tone) => ({ tone, width: `${Math.round((value.counts[tone] / value.total) * 1000) / 10}%` })) : null,
    legend: value.total ? toneList(value.counts, false).join(' · ') : '',
    listeners: listeners
      ? {
          score:
            listeners.rating !== null
              ? oneDecimal(listeners.rating)
              : t('discover.sentiment.positiveShare', { percent: formatPercent((listeners.positivePercent ?? 0) / 100) }),
          count: t('discover.sentiment.listenerCount', { count: listeners.count, shown: formatCompactNumber(listeners.count) }),
        }
      : null,
    critics: critics
      ? critics.counts
        ? toneList(critics.counts, true).join(', ')
        : props.pending
          ? t('discover.sentiment.reading')
          : t('discover.sentiment.reviews', { count: critics.total, shown: formatNumber(critics.total) })
      : '',
  }
})
</script>

<template>
  <div v-if="view" role="group" :aria-label="t('discover.sentiment.label')" class="space-y-3">
    <div v-if="view.reserve" data-sentiment="score" data-placeholder class="flex flex-wrap items-center gap-x-3 gap-y-1" aria-hidden="true">
      <!-- Invisible stand-in text in the real classes gives the filled row's exact height, with no figures shown. -->
      <span class="rounded-xs bg-muted text-3xl leading-none font-semibold"><span class="invisible">00%</span></span>
      <span class="invisible text-[13px]">{{ t('discover.sentiment.positiveWord') }}</span>
    </div>
    <div v-else-if="view.big" data-sentiment="score" class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span class="flex items-center gap-2">
        <span class="text-3xl leading-none font-semibold tabular-nums" aria-hidden="true">{{ view.big }}</span>
        <span v-if="view.bigLabel" class="sr-only">{{ view.bigLabel }}</span>
        <span v-if="view.stars !== null" aria-hidden="true" class="flex"><PersonalRatingStars :rating="view.stars" :size="16" /></span>
      </span>
      <span v-if="view.side" class="text-[13px] text-muted-foreground">{{ view.side }}</span>
    </div>
    <div v-if="view.reserve" data-sentiment="split" data-placeholder class="space-y-1.5" aria-hidden="true">
      <div class="flex h-1.5 overflow-hidden rounded-xs bg-muted" />
      <p class="invisible text-xs">{{ t('discover.sentiment.toneCount.positive', { shown: '0' }) }}</p>
    </div>
    <div v-else-if="view.bar" data-sentiment="split" class="space-y-1.5">
      <div class="flex h-1.5 overflow-hidden rounded-xs bg-muted" aria-hidden="true">
        <span v-for="part in view.bar" :key="part.tone" :class="BAR_CLASSES[part.tone]" :style="{ width: part.width }" />
      </div>
      <p class="text-xs text-muted-foreground">{{ view.legend }}</p>
    </div>
    <div
      v-if="view.listeners || view.critics"
      data-sentiment="sources"
      class="flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]"
      :class="{ 'border-t border-border pt-2.5': view.reserve || view.big || view.bar }"
    >
      <span v-if="view.listeners" data-sentiment="listeners" class="inline-flex flex-wrap items-center gap-x-1.5">
        <Headphones :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="font-semibold">{{ t('discover.sentiment.listeners') }}</span>
        <span>{{ view.listeners.score }}</span>
        <span class="text-muted-foreground">{{ view.listeners.count }}</span>
      </span>
      <span v-if="view.critics" data-sentiment="critics" class="inline-flex flex-wrap items-center gap-x-1.5">
        <Newspaper :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="font-semibold">{{ t('discover.sentiment.critics') }}</span>
        <span class="text-muted-foreground">{{ view.critics }}</span>
      </span>
    </div>
  </div>
</template>
