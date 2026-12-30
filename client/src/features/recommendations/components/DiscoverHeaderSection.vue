<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useElementSize, useScroll } from '@vueuse/core'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverArticleBook, DiscoverItem, DiscoverWebArticle, TableDensity } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'
import { useDisplaySettings, type BookViewMode } from '@/composables/useDisplaySettings'
import { formatNumber } from '@/i18n/formatters'
import { tasteIdForRow } from '../composables/useDiscoverTastes'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardLocation } from '../lib/discover-awards'
import { httpsCoverUrl } from '../lib/discover-books'
import { latestAgeText, latestReason } from '../lib/discover-latest'
import type { DiscoverFeedRow } from '../lib/discover-rows'
import ArticleBook from './DiscoverArticleBook.vue'
import { articleRequestKey } from '../lib/discover-request'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverIndexRow from './DiscoverIndexRow.vue'
import DiscoverSaveButton from './DiscoverSaveButton.vue'

const props = defineProps<{
  row: DiscoverFeedRow
  viewMode: BookViewMode
  rowDensity: TableDensity
  eager?: boolean
  full?: boolean
  articleBooks?: DiscoverWebArticle
  articleBookRequested?: (entry: DiscoverArticleBook) => boolean
  to?: RouteLocationRaw
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{
  detail: [id: string, book: DiscoverItem, trigger: HTMLElement]
  request: [book: DiscoverItem]
  requestArticleBook: [book: DiscoverArticleBook]
  hideTaste: [rowId: string]
}>()
const { t } = useI18n()
const { sectionTitle, headerDescription, sourceLabel, awardShortTitle } = useDiscoverLabels()
const heading = useId()
const rail = useTemplateRef<HTMLElement>('rail')
const { width } = useElementSize(rail)
// Every grid cover gets one 5:6 slot at the reader's cover width, so audiobook squares and 2:3 books line up on the row's bottom edge.
const { portraitCoverSize, gridGap } = useDisplaySettings()
const coverWidth = computed(() => Math.min(portraitCoverSize.value, width.value || portraitCoverSize.value))
const railStyle = computed(() => ({
  gap: `${gridGap.value}px`,
  ...(props.full ? { gridTemplateColumns: `repeat(auto-fill, ${coverWidth.value}px)` } : {}),
}))
const { x, arrivedState, measure } = useScroll(rail, { behavior: 'smooth', offset: { left: 2, right: 2 } })
const overflowing = shallowRef(false)
const list = computed(() => props.viewMode !== 'grid')
const books = computed(() => (list.value && !props.full ? props.row.items.slice(0, 6) : props.row.items))
const entries = computed<{ key: string; book?: DiscoverItem; articleBook?: DiscoverArticleBook }[]>(() => {
  const byKey = new Map(books.value.map((book) => [book.workKey, book]))
  if (!props.articleBooks) return books.value.map((book) => ({ key: book.workKey, book }))
  return props.articleBooks.entries.flatMap<{ key: string; book?: DiscoverItem; articleBook?: DiscoverArticleBook }>((entry) => {
    if (!('workKey' in entry)) return [{ key: `article:${entry.position}`, articleBook: entry }]
    const book = byKey.get(entry.workKey)
    return book ? [{ key: entry.workKey, book }] : []
  })
})
const articleCount = computed(() => {
  const article = props.articleBooks
  return article && article.named !== null && article.shown < article.named
    ? t('recommendations.v14.articleCount', { shown: formatNumber(article.shown), named: formatNumber(article.named) })
    : ''
})
watch(
  [width, books, rail],
  () => {
    overflowing.value = !!width.value && (rail.value?.scrollWidth ?? 0) > width.value + 2
    measure()
  },
  { flush: 'post' },
)
const listTotal = computed(() => props.row.articleTotal ?? props.row.total)
const showAll = computed(() => !props.full && props.to && (listTotal.value > books.value.length || overflowing.value))
const header = computed(() => props.row.header)
const recommended = computed(() => header.value?.kind === 'highly_recommended')
const section = computed(
  () => header.value && { ...header.value, kind: header.value.kind === 'highly_recommended' ? ('list' as const) : header.value.kind },
)
const title = computed(() => (section.value ? sectionTitle(section.value) : props.row.title))
const card = computed(() => props.row.card)
const description = computed(() => (header.value?.kind === 'award' ? headerDescription(header.value) : (props.row.about ?? '')))
const source = computed(
  () =>
    card.value?.sourceName ||
    (recommended.value
      ? ''
      : props.row.personal
        ? t('recommendations.v14.made')
        : section.value
          ? sourceLabel(section.value) || t(`recommendations.browse.sources.${section.value.source}`)
          : ''),
)
const age = computed(() => {
  if (recommended.value) return ''
  if (card.value) return latestAgeText(t, card.value)
  if (props.row.generatedAt) return latestAgeText(t, { dated: 'published', datedAt: props.row.generatedAt })
  return header.value?.year ? String(header.value.year) : ''
})
const reason = computed(() => {
  if (card.value?.reason) {
    const text = latestReason(card.value.reason)
    return t(text.key, text.params ?? {})
  }
  return props.row.personal && header.value ? headerDescription(header.value) : ''
})
const article = computed(() => httpsCoverUrl(card.value?.articleUrl ?? header.value?.sourceUrl ?? null))
const more = computed(() => {
  const id = header.value?.awardId ?? card.value?.awardId
  const year = header.value?.year ?? card.value?.link?.year
  return id ? awardLocation(id, year ?? undefined) : null
})

function previous() {
  x.value -= width.value * 0.85
}
function next() {
  x.value += width.value * 0.85
}
function handleHideTaste() {
  emit('hideTaste', props.row.id)
}
function handleDetail(book: DiscoverItem, trigger: HTMLElement) {
  emit('detail', props.row.id, book, trigger)
}
function handleRequestArticleBook(book: DiscoverArticleBook) {
  emit('requestArticleBook', book)
}
function handleRequest(book: DiscoverItem) {
  emit('request', book)
}
</script>

<template>
  <section :data-discover-shelf="row.id" :aria-labelledby="heading" class="min-w-0">
    <div class="flex min-h-8 items-center gap-2">
      <h2 :id="heading" class="min-w-0 font-serif text-base leading-tight font-semibold">{{ title }}</h2>
      <span class="h-px flex-1 bg-border" aria-hidden="true" />
      <RouterLink
        v-if="showAll && to"
        :to="to"
        data-discover-show-all
        class="inline-flex min-h-8 shrink-0 items-center rounded-sm px-1 text-xs font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring max-[699px]:min-h-11"
        >{{ t('recommendations.browse.showAll', { count: formatNumber(listTotal) }) }}</RouterLink
      >
      <div v-if="!list && !full && overflowing" class="hidden items-center gap-1 min-[700px]:flex">
        <button
          type="button"
          :disabled="arrivedState.left"
          :aria-label="t('recommendations.v14.previous')"
          class="grid size-8 place-items-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
          @click="previous"
        >
          <ChevronLeft :size="15" aria-hidden="true" />
        </button>
        <button
          type="button"
          :disabled="arrivedState.right"
          :aria-label="t('recommendations.v14.next')"
          class="grid size-8 place-items-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
          @click="next"
        >
          <ChevronRight :size="15" aria-hidden="true" />
        </button>
      </div>
      <button
        v-if="tasteIdForRow(row.id)"
        type="button"
        class="min-h-8 shrink-0 rounded-sm px-1 text-xs text-muted-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring max-[699px]:min-h-11"
        @click="handleHideTaste"
      >
        {{ t('recommendations.taste.hide') }}
      </button>
      <slot name="actions" />
      <DiscoverSaveButton v-if="(!row.personal || row.allowSavedPersonal) && (card || row.saveTarget)" :item="(card ?? row.saveTarget)!" />
    </div>
    <p
      v-if="source || age || reason || row.matched || article || articleCount"
      class="mb-2 flex flex-wrap items-center gap-x-1 text-[12.5px] text-muted-foreground"
    >
      <span v-if="source">{{ source }}</span>
      <span v-if="age">{{ source ? '· ' : '' }}{{ age }}</span>
      <span v-if="!row.personal && row.matched" class="font-semibold text-primary"
        >· {{ t('recommendations.v14.matches', { count: row.matched }) }}</span
      >
      <span v-if="reason">{{ source || age ? '· ' : '' }}{{ reason }}</span>
      <span v-if="article && (source || age || reason || (!row.personal && row.matched))" aria-hidden="true">·</span>
      <a v-if="article" :href="article" rel="noopener noreferrer" target="_blank" class="font-medium text-primary underline">{{
        t('recommendations.v14.article')
      }}</a>
      <span v-if="articleCount" data-discover-article-count
        >{{ source || age || reason || row.matched || article ? '· ' : '' }}{{ articleCount }}</span
      >
    </p>
    <div v-if="description" data-discover-about class="mb-2 flex gap-2 text-[12.5px] text-muted-foreground">
      <p data-discover-about-text class="line-clamp-1">{{ description }}</p>
      <RouterLink
        v-if="more"
        :to="more"
        :aria-label="t('recommendations.picks.header.moreAbout', { award: header?.awardId ? awardShortTitle(header.awardId, title) : title })"
        class="shrink-0 font-semibold text-primary hover:underline"
        >{{ t('recommendations.awards.more') }}</RouterLink
      >
    </div>
    <div
      v-if="!list"
      ref="rail"
      :class="
        full ? 'grid' : 'flex snap-x snap-proximity overflow-x-auto overscroll-x-contain [scrollbar-width:thin] max-[699px]:[scrollbar-width:none]'
      "
      class="pb-2"
      :style="railStyle"
    >
      <template v-for="entry in entries" :key="entry.key">
        <DiscoverCard
          v-if="entry.book"
          :book="entry.book"
          shape="row"
          :eager="eager"
          :show-reason="row.personal ?? false"
          :row="header"
          :show-sentiment="header?.kind === 'highly_recommended'"
          class="snap-start"
          :style="{ width: `${coverWidth}px` }"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          @detail="handleDetail"
          @request="handleRequest"
        />
        <ArticleBook
          v-else-if="entry.articleBook"
          :entry="entry.articleBook"
          :list="false"
          :density="rowDensity"
          :can-request="canRequest"
          :busy="busy"
          :submitting="pending === articleRequestKey(entry.articleBook)"
          :requested="articleBookRequested?.(entry.articleBook) ?? false"
          @request="handleRequestArticleBook"
        />
      </template>
    </div>
    <div v-else class="grid min-w-0 grid-cols-1 gap-x-3.5 @[40rem]/page:grid-cols-[repeat(2,minmax(0,1fr))]">
      <template v-for="entry in entries" :key="entry.key">
        <DiscoverIndexRow
          v-if="entry.book"
          :book="entry.book"
          square
          :eager="eager"
          :density="rowDensity"
          :row="header"
          :show-sentiment="header?.kind === 'highly_recommended'"
          :show-reason="row.personal ?? false"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          @detail="handleDetail"
          @request="handleRequest"
        />
        <ArticleBook
          v-else-if="entry.articleBook"
          :entry="entry.articleBook"
          :list="true"
          :density="rowDensity"
          :can-request="canRequest"
          :busy="busy"
          :submitting="pending === articleRequestKey(entry.articleBook)"
          :requested="articleBookRequested?.(entry.articleBook) ?? false"
          @request="handleRequestArticleBook"
        />
      </template>
    </div>
  </section>
</template>
