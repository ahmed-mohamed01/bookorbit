<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useElementSize, useScroll } from '@vueuse/core'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverItem, TableDensity } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'
import { useDisplaySettings, type BookViewMode } from '@/composables/useDisplaySettings'
import { formatNumber } from '@/i18n/formatters'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardLocation } from '../lib/discover-awards'
import { httpsCoverUrl } from '../lib/discover-books'
import { latestAgeText, latestReason } from '../lib/discover-latest'
import type { DiscoverFeedRow } from '../lib/discover-rows'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverIndexRow from './DiscoverIndexRow.vue'
import DiscoverSaveButton from './DiscoverSaveButton.vue'

const props = defineProps<{
  row: DiscoverFeedRow
  viewMode: BookViewMode
  rowDensity: TableDensity
  eager?: boolean
  full?: boolean
  to?: RouteLocationRaw
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{
  detail: [id: string, book: DiscoverItem, trigger: HTMLElement]
  request: [book: DiscoverItem]
}>()
const { t } = useI18n()
const { sectionTitle, headerDescription, sourceLabel, awardShortTitle } = useDiscoverLabels()
const heading = useId()
const rail = useTemplateRef<HTMLElement>('rail')
const { width } = useElementSize(rail)
// Every cover gets one square slot of the reader's own cover size, so a row never mixes sizes; taller art fits inside it.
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
watch(
  [width, books, rail],
  () => {
    overflowing.value = !!width.value && (rail.value?.scrollWidth ?? 0) > width.value + 2
    measure()
  },
  { flush: 'post' },
)
const showAll = computed(() => !props.full && props.to && (props.row.total > books.value.length || overflowing.value))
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
function handleDetail(book: DiscoverItem, trigger: HTMLElement) {
  emit('detail', props.row.id, book, trigger)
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
        >{{ t('recommendations.browse.showAll', { count: formatNumber(row.total) }) }}</RouterLink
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
      <slot name="actions" />
      <DiscoverSaveButton v-if="(!row.personal || row.allowSavedPersonal) && (card || row.saveTarget)" :item="(card ?? row.saveTarget)!" />
    </div>
    <p v-if="source || age || reason || row.matched || article" class="mb-2 flex flex-wrap items-center gap-x-1 text-[12.5px] text-muted-foreground">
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
      <DiscoverCard
        v-for="book in books"
        :key="book.workKey"
        :book="book"
        square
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
    </div>
    <div v-else class="grid min-w-0 grid-cols-1 gap-x-3.5 @[40rem]/page:grid-cols-[repeat(2,minmax(0,1fr))]">
      <DiscoverIndexRow
        v-for="book in books"
        :key="book.workKey"
        :book="book"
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
    </div>
  </section>
</template>
