<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Headphones, Sparkles, Star } from '@lucide/vue'
import type { DiscoverOpinionsResponse, DiscoverReaderSentiment, DiscoverTone } from '@bookorbit/types'
import { formatCompactNumber, formatNumber, formatPercent } from '@/i18n/formatters'
import { useExpandable } from '../composables/useExpandable'
import { opinionsHeader, TONES, type ToneCounts } from '../lib/discover-opinions-header'
import { pointTopic, verdict } from '../lib/discover-reviews'
import DiscoverMoreButton from './DiscoverMoreButton.vue'

const CLOSED_POINTS = 3
// Fewer critics than this, and no listeners: the lean is told in words, as a share of them would mean nothing.
const MIN_CRITICS_FOR_SHARE = 3
const SOURCES = ['audible', 'hardcover', 'goodreads', 'reddit', 'critics'] as const
// Theme shades with light and dark values; the only colours in the block that carry meaning.
const BAR_CLASSES: Record<DiscoverTone, string> = { positive: 'bg-success', mixed: 'bg-warning', negative: 'bg-destructive' }

const props = defineProps<{
  summary: DiscoverOpinionsResponse['summary']
  /** The summary is being written: its place is held, so nothing below moves when it lands. */
  pending: boolean
  limited: boolean
  audible: { rating: number; count: number } | null
  readers: DiscoverReaderSentiment | null
  criticTone: ToneCounts | null
  criticCount: number
}>()
const { t } = useI18n()
const { open, cut, toggle } = useExpandable()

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
  if (!value) return { title: '', rating: '', share: '', bar: null, legend: '', reserve: false }
  // An average with no spread behind it: a critic or two alone would read as what everyone thinks.
  const counted = value.total > 0 && !(value.listeners && !value.ratings)
  const lean = counted ? verdict(value.counts) : null
  const shared = counted && (value.listeners !== null || props.criticCount >= MIN_CRITICS_FOR_SHARE)
  const percent = shared ? formatPercent((value.positivePercent ?? 0) / 100) : ''
  return {
    title: lean ? t(`recommendations.opinions.verdict.${lean}`) : '',
    rating: value.rating === null ? '' : oneDecimal(value.rating),
    share: percent ? t('recommendations.sentiment.positiveShare', { percent }) : '',
    bar: shared ? TONES.map((tone) => ({ tone, count: value.counts[tone] })).filter(({ count }) => count > 0) : null,
    legend: TONES.map((tone) => t(`recommendations.sentiment.toneCount.${tone}`, { shown: formatNumber(value.counts[tone]) })).join(', '),
    // Critics alone, still being labelled: the bar's place is held too.
    reserve: props.pending && !counted && !value.listeners && props.criticCount >= MIN_CRITICS_FOR_SHARE,
  }
})
const title = computed(() => {
  const count = header.value?.listeners?.count
  if (view.value.title) return view.value.title
  if (count) return t('recommendations.opinions.contentsRatings', { count, shown: formatCompactNumber(count) })
  return props.pending ? t('recommendations.sentiment.reading') : ''
})

const points = computed(() =>
  (props.summary?.points ?? []).map((point) => {
    const { topic, text } = pointTopic(point)
    return { topic, text, audibleOnly: topic === 'Narration' }
  }),
)
const shown = computed(() => (open.value ? points.value : points.value.slice(0, CLOSED_POINTS)))

const sources = computed(() => {
  const counts = props.summary?.sources
  if (!counts) return []
  return SOURCES.filter((source) => counts[source] > 0).map((source) => ({
    source,
    count: counts[source],
    name: t(`recommendations.opinions.sources.${source}`),
    shown: t(source === 'reddit' ? 'recommendations.opinions.commentCount' : 'recommendations.opinions.reviewCount', { count: counts[source] }),
  }))
})
const note = computed(() => {
  if (props.pending && !props.summary) return t('recommendations.opinions.summarizing')
  if (!props.summary) return props.limited ? t('recommendations.opinions.limit') : ''
  if (sources.value.length) {
    return t('recommendations.opinions.summaryFrom', {
      reviews: t('recommendations.opinions.reviewCount', { count: sources.value.reduce((sum, { count }) => sum + count, 0) }),
      sources: t('recommendations.opinions.sourceCount', { count: sources.value.length }),
    })
  }
  // An older summary names only its two sources.
  const { audibleReviews, criticReviews } = props.summary
  const audible = audibleReviews ? t('recommendations.opinions.audibleReviews', { count: audibleReviews }) : ''
  const critic = criticReviews ? t('recommendations.opinions.criticReviews', { count: criticReviews }) : ''
  if (audible && critic) return t('recommendations.opinions.summaryNoteBoth', { audible, critic })
  return audible || critic ? t('recommendations.opinions.summaryNote', { source: audible || critic }) : ''
})
const expandable = computed(() => cut.value || points.value.length > CLOSED_POINTS || sources.value.length > 0)

// Once held, the points keep that height while closed, however short they turn out.
const held = shallowRef(false)
watch(
  () => props.pending && !props.summary,
  (waiting) => {
    if (waiting) held.value = true
  },
  { immediate: true },
)
const holding = computed(() => held.value && !open.value && (props.pending || points.value.length > 0))
</script>

<template>
  <div ref="card" class="space-y-2.5 rounded-lg border border-border bg-card px-3.5 py-3">
    <div v-if="title || view.rating" class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span class="inline-flex items-center gap-2 text-[15px] leading-snug font-bold">
        <Sparkles v-if="summary || pending" :size="16" class="shrink-0 text-primary" aria-hidden="true" />{{ title }}
      </span>
      <span v-if="view.rating || view.share" data-sentiment="score" class="inline-flex items-center gap-1 text-[13px] text-muted-foreground">
        <template v-if="view.rating">
          <Star :size="14" class="fill-current text-warning" aria-hidden="true" />
          <strong class="font-semibold text-foreground" aria-hidden="true">{{ view.rating }}</strong>
          <span class="sr-only">{{ t('recommendations.sentiment.ratingLabel', { rating: view.rating }) }}</span>
        </template>
        <span v-if="view.rating && view.share" aria-hidden="true">·</span>
        <span v-if="view.share">{{ view.share }}</span>
      </span>
    </div>
    <div v-if="view.bar" data-sentiment="bar" role="img" :aria-label="view.legend" class="flex h-1.5 gap-0.5">
      <span v-for="part in view.bar" :key="part.tone" class="min-w-1 rounded-xs" :class="BAR_CLASSES[part.tone]" :style="{ flexGrow: part.count }" />
    </div>
    <div v-else-if="view.reserve" data-sentiment="bar" data-placeholder class="h-1.5 rounded-xs bg-muted" aria-hidden="true" />

    <div v-if="shown.length || holding" :class="{ 'min-h-[8.625rem]': holding }">
      <ul v-if="shown.length" class="list-disc space-y-1.5 ps-4 text-sm leading-normal">
        <li v-for="(point, index) in shown" :key="index">
          <span data-clamp class="wrap-anywhere" :class="open ? '' : 'line-clamp-2'">
            <strong v-if="point.topic" class="font-semibold">{{ point.topic }}: </strong>{{ point.text }}
            <span v-if="point.audibleOnly" class="ms-1 inline-flex items-center gap-1 align-[-2px] text-xs text-muted-foreground">
              <Headphones :size="13" aria-hidden="true" />{{ t('recommendations.opinions.audibleOnly') }}
            </span>
          </span>
        </li>
      </ul>
      <div v-else class="space-y-4 pt-1" aria-hidden="true">
        <div v-for="line in CLOSED_POINTS" :key="line" class="space-y-2.5">
          <span class="block h-2.5 rounded-xs bg-muted" /><span class="block h-2.5 w-2/3 rounded-xs bg-muted" />
        </div>
      </div>
    </div>

    <dl v-if="open && sources.length" class="space-y-0.5 border-t border-border pt-2 text-xs text-muted-foreground">
      <div v-for="line in sources" :key="line.source" class="flex min-h-5 items-center justify-between gap-3">
        <dt>{{ line.name }}</dt>
        <dd>{{ line.shown }}</dd>
      </div>
    </dl>
    <div v-if="note || expandable" class="flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground">
      <span class="min-w-0" :role="pending ? 'status' : undefined">{{ note }}</span>
      <DiscoverMoreButton v-if="expandable" :open="open" :of="t('recommendations.opinions.summaryHeading')" @toggle="toggle" />
    </div>
  </div>
</template>
