<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Star } from '@lucide/vue'
import type { DiscoverItem, DiscoverOpinionsResponse, DiscoverReaderReview, DiscoverReddit, DiscoverSiteReview } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatDate, formatNumber } from '@/i18n/formatters'
import {
  isCritical,
  REVIEW_SORTS,
  REVIEW_SOURCES,
  reviewCards,
  sortReviews,
  type ReviewCard,
  type ReviewFilter,
  type ReviewSort,
} from '../lib/discover-reviews'
import DiscoverClampedText from './DiscoverClampedText.vue'
import DiscoverOpinionsReddit from './DiscoverOpinionsReddit.vue'

const FIRST_SHOWN = 6
// Added by each press, so a long list is not drawn all at once.
const STEP = 20
// Shares of the row, so the longest names fit a 360 px phone.
const WIDTHS: Partial<Record<ReviewFilter, string>> = { all: 'flex-[0.6]', hardcover: 'flex-[1.2]', goodreads: 'flex-[1.2]' }

const props = defineProps<{
  reviews: DiscoverReaderReview[]
  siteReviews: DiscoverSiteReview[]
  siteRatings: NonNullable<DiscoverOpinionsResponse['siteRatings']>
  audibleRating: number | null
  reddit: (DiscoverReddit & { commentCount: number }) | null
  pending: boolean
}>()
const emit = defineEmits<{ open: [book: DiscoverItem] }>()
const { t } = useI18n()
const filter = shallowRef<ReviewFilter>('all')
const sort = shallowRef<ReviewSort>('helpful')
const count = shallowRef(FIRST_SHOWN)
const list = useTemplateRef<HTMLElement>('list')
const held = shallowRef(0)

const oneDecimal = (value: number) => formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const sourceName = (source: string) => t(`recommendations.opinions.sources.${source}`)

const cards = computed(() => reviewCards(props.reviews, props.siteReviews))
/** Reviews that came while others were on screen: nothing goes above those until the reader sorts or filters. */
const late = shallowRef<ReadonlySet<string>>(new Set())
const redditLate = shallowRef(false)
watch([cards, () => Boolean(props.reddit)], ([now, hasReddit], [before, hadReddit]) => {
  const known = new Set(before.map(({ key }) => key))
  // What is on screen stays where it is; the Reddit block counts as much as a review. The panel is keyed by book.
  const sameBook = hadReddit || now.some(({ key }) => known.has(key))
  late.value = new Set(sameBook ? now.flatMap(({ key }) => (!known.has(key) || late.value.has(key) ? [key] : [])) : [])
  redditLate.value = sameBook && hasReddit && (redditLate.value || !hadReddit)
})
const settled = computed(() => cards.value.filter(({ key }) => !late.value.has(key)))
const ratings = computed(() => {
  const all = new Map<string, number>(props.siteRatings.map(({ source, rating }) => [source, rating]))
  if (props.audibleRating !== null) all.set('audible', props.audibleRating)
  return all
})
const present = computed(() => REVIEW_SOURCES.filter((source) => settled.value.some((card) => card.source === source)))
const filters = computed(() => {
  const reddit = redditLate.value ? null : props.reddit
  if (present.value.length + (reddit ? 1 : 0) < 2) return []
  const options: { value: ReviewFilter; label: string; note: string; star: boolean }[] = [
    { value: 'all', label: t('recommendations.sentiment.all'), note: formatNumber(cards.value.length + (reddit?.commentCount ?? 0)), star: false },
  ]
  for (const source of present.value) {
    const rating = ratings.value.get(source)
    const total = cards.value.filter((card) => card.source === source).length
    options.push({
      value: source,
      label: sourceName(source),
      note: rating === undefined ? formatNumber(total) : oneDecimal(rating),
      star: rating !== undefined,
    })
  }
  if (reddit) {
    const note = reddit.threads.length
      ? t('recommendations.opinions.threadCount', { count: reddit.threads.length })
      : t('recommendations.opinions.commentCount', { count: reddit.commentCount })
    options.push({ value: 'reddit', label: sourceName('reddit'), note, star: false })
  }
  return options
})
// Ratings the filter does not carry: sites with no review here, and the only site when there is no filter.
const ratingLine = computed(() => {
  const line = (sources: string[], key: string) =>
    sources.length ? t(key, { ratings: sources.map((source) => `${sourceName(source)} ${oneDecimal(ratings.value.get(source)!)}`).join(' · ') }) : ''
  const sites = props.siteRatings.map(({ source }) => source as string)
  const reviewed = (source: string) => (present.value as string[]).includes(source)
  return [
    filters.value.length ? '' : line(sites.filter(reviewed), 'recommendations.opinions.ratingsShown'),
    line(
      sites.filter((source) => !reviewed(source)),
      'recommendations.opinions.ratingOnly',
    ),
  ]
    .filter(Boolean)
    .join('; ')
})

const sorts = computed(() => REVIEW_SORTS.filter((value) => value !== 'critical' || cards.value.some(isCritical)))
const pool = computed(() => {
  if (filter.value === 'reddit') return []
  const from = (list: ReviewCard[]) => sortReviews(filter.value === 'all' ? list : list.filter((card) => card.source === filter.value), sort.value)
  return [...from(settled.value), ...from(cards.value.filter(({ key }) => late.value.has(key)))]
})
const shown = computed(() => pool.value.slice(0, count.value))
const hidden = computed(() => pool.value.length - shown.value.length)

// The answer with the summary may leave out what was picked.
watch([filters, sorts], () => {
  if (filter.value !== 'all' && !filters.value.some(({ value }) => value === filter.value)) filter.value = 'all'
  if (!sorts.value.includes(sort.value)) sort.value = 'helpful'
})

// A source with few reviews would shorten the page and drop the filter away from the pointer on it.
function holdPlace() {
  let scroller = list.value?.parentElement
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
  if (!list.value || !scroller) return
  const below = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  // Heights are read in whole pixels; one more keeps what they round off.
  held.value = Math.max(0, list.value.offsetHeight + 1 - below)
}

function placeLate() {
  late.value = new Set()
  redditLate.value = false
}

function pick(value: ReviewFilter) {
  if (value === filter.value) return
  holdPlace()
  placeLate()
  filter.value = value
  count.value = FIRST_SHOWN
}

function pickSort(value: unknown) {
  holdPlace()
  placeLate()
  sort.value = value as ReviewSort
  count.value = FIRST_SHOWN
}

function showMore() {
  count.value = hidden.value ? count.value + STEP : FIRST_SHOWN
}

function meta({ story, performance, submittedAt }: ReviewCard) {
  const date = Number.isNaN(Date.parse(submittedAt)) ? '' : formatDate(new Date(submittedAt), { month: 'short', year: 'numeric', timeZone: 'UTC' })
  return [
    story === null ? '' : t('recommendations.opinions.story', { rating: story }),
    performance === null ? '' : t('recommendations.opinions.narration', { rating: performance }),
    date,
  ]
    .filter(Boolean)
    .join(' · ')
}

function openBook(book: DiscoverItem) {
  emit('open', book)
}
</script>

<template>
  <section ref="list" class="space-y-2" :style="{ minHeight: held ? `${held}px` : undefined }">
    <div class="flex min-h-7 items-center justify-between gap-3">
      <h3 class="text-[13px] font-semibold text-primary">{{ t('recommendations.opinions.reviewsHeading') }}</h3>
      <!-- Kept in place, unseen, where there is nothing to sort, so the row below does not move. -->
      <DropdownMenu v-if="cards.length > 1">
        <DropdownMenuTrigger as-child>
          <button
            type="button"
            class="-my-2 -me-1 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-1 text-[13px] font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :class="{ invisible: filter === 'reddit' }"
            :aria-label="t('recommendations.opinions.sortedBy', { sort: t(`recommendations.opinions.${sort}`) })"
          >
            {{ t(`recommendations.opinions.${sort}`) }}<ChevronDown :size="15" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup :model-value="sort" @update:model-value="pickSort">
            <DropdownMenuRadioItem v-for="value in sorts" :key="value" :value="value" class="cursor-pointer [@media(pointer:coarse)]:min-h-11">{{
              t(`recommendations.opinions.${value}`)
            }}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div
      v-if="filters.length"
      role="group"
      :aria-label="t('recommendations.opinions.showFrom')"
      class="flex gap-0.5 rounded-lg border border-border bg-card p-1"
    >
      <button
        v-for="option in filters"
        :key="option.value"
        type="button"
        :data-source="option.value"
        :aria-pressed="filter === option.value"
        class="flex min-h-12 min-w-0 cursor-pointer flex-col items-center justify-center rounded-md py-1 leading-snug focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="[WIDTHS[option.value] ?? 'flex-1', filter === option.value ? 'bg-surface-4' : 'hover:bg-muted']"
        @click="pick(option.value)"
      >
        <span class="max-w-full truncate text-[12.5px] font-semibold">{{ option.label }}</span>
        <span class="inline-flex items-center gap-0.5 text-xs whitespace-nowrap text-muted-foreground">
          <Star v-if="option.star" :size="11" class="fill-current text-warning" aria-hidden="true" />{{ option.note }}
        </span>
      </button>
    </div>
    <p v-if="ratingLine && filter === 'all'" data-rating-only class="px-0.5 text-xs text-muted-foreground">{{ ratingLine }}</p>
    <DiscoverOpinionsReddit
      v-if="reddit && !redditLate"
      v-show="filter === 'all' || filter === 'reddit'"
      :reddit="reddit"
      :pending="pending"
      @open="openBook"
    />
    <article v-for="card in shown" :key="card.key" :data-review="card.source" class="space-y-1.5 rounded-lg border border-border bg-card px-3.5 py-3">
      <div class="flex items-center justify-between gap-3">
        <PersonalRatingStars :rating="card.rating" :size="14" history />
        <span class="flex items-center gap-2 text-xs">
          <span v-if="card.critical && sort !== 'critical'" class="text-warning">{{ t('recommendations.opinions.critical') }}</span>
          <span class="font-semibold">{{ sourceName(card.source) }}</span>
        </span>
      </div>
      <h4 v-if="card.title" class="text-sm leading-snug font-semibold wrap-anywhere">{{ card.title }}</h4>
      <DiscoverClampedText :text="card.body" :lines="3" :of="t('recommendations.opinions.thisReview', { source: sourceName(card.source) })">
        <template v-if="meta(card)" #default>{{ meta(card) }}</template>
      </DiscoverClampedText>
    </article>
    <button
      v-if="pool.length > FIRST_SHOWN"
      type="button"
      class="min-h-11 w-full cursor-pointer rounded-lg border border-border bg-card px-3 text-[13px] font-semibold text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      @click="showMore"
    >
      {{ hidden ? t('recommendations.opinions.showMoreReviews', { count: hidden }) : t('recommendations.sentiment.fewerReviews') }}
    </button>
    <DiscoverOpinionsReddit v-if="reddit && redditLate" v-show="filter === 'all'" :reddit="reddit" :pending="pending" @open="openBook" />
  </section>
</template>
