<script setup lang="ts">
import { computed, useId, useTemplateRef } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import type { DiscoverBrowseHeader, DiscoverItem, TableDensity } from '@bookorbit/types'
import type { BookViewMode } from '@/composables/useDisplaySettings'
import { formatNumber } from '@/i18n/formatters'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { headerLocation } from '../lib/discover-awards'
import { usesSquareCover } from '../lib/discover-books'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverIndexRow from './DiscoverIndexRow.vue'

const props = defineProps<{
  header: DiscoverBrowseHeader
  viewMode: BookViewMode
  coverSize: number
  gridGap: number
  rowDensity: TableDensity
  eager?: boolean
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{
  row: [id: string, trigger: HTMLElement]
  detail: [id: string, book: DiscoverItem, trigger: HTMLElement]
  request: [book: DiscoverItem]
}>()
const { t } = useI18n()
const { sectionTitle, sourceLabel, headerDescription, awardShortTitle, rowSourceTag, cardReason } = useDiscoverLabels()
const headingId = useId()
const sourceId = useId()
const section = computed(() => ({ ...props.header, kind: props.header.kind === 'highly_recommended' ? ('list' as const) : props.header.kind }))
const title = computed(() => sectionTitle(section.value))
const cardRow = computed(() => ({ kind: props.header.kind, title: props.header.title }))
const square = computed(() => usesSquareCover(section.value.kind))
const about = computed(() => headerDescription(props.header))
const source = computed(() =>
  rowSourceTag(props.header, sourceLabel(section.value) || t(`recommendations.browse.sources.${props.header.source}`), title.value, about.value),
)
const showSource = computed(() => Boolean(source.value))
const awardName = computed(() => (props.header.awardId ? awardShortTitle(props.header.awardId, title.value) : title.value))
const rail = useTemplateRef<HTMLElement>('rail')
const { width } = useElementSize(rail)
const coverWidth = computed(() => Math.min(props.coverSize, width.value || props.coverSize))
const visibleCount = computed(() => {
  if (props.viewMode !== 'grid' || !width.value) return 8
  return Math.min(8, Math.floor((width.value + props.gridGap) / (coverWidth.value + props.gridGap)))
})
const shown = computed(() => props.header.items.slice(0, visibleCount.value))
// The reason line keeps one height across the row, but only when some card has a reason to show.
const showReason = computed(() => shown.value.some((book) => cardReason(book, cardRow.value)))
const showAll = computed(() => headerLocation(props.header))

function handleRow(event: MouseEvent) {
  emit('row', props.header.id, event.currentTarget as HTMLElement)
}

function handleDetail(book: DiscoverItem, trigger: HTMLElement) {
  emit('detail', props.header.id, book, trigger)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}
</script>

<template>
  <section :data-discover-shelf="header.id" :aria-labelledby="headingId" class="min-w-0">
    <h2 :id="headingId" class="sticky -top-3 z-10 -mt-3 mb-1.5 flex min-h-8 min-w-0 items-center gap-2.5 bg-background pt-4 pb-1">
      <button
        type="button"
        class="min-w-0 truncate rounded-sm text-start font-serif text-[15px] leading-tight font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        :title="title"
        data-discover-row
        :aria-label="t('recommendations.openShelf', { shelf: title, count: header.total })"
        :aria-describedby="showSource ? sourceId : undefined"
        @click="handleRow"
      >
        {{ title }}
      </button>
      <span v-if="showSource" :id="sourceId" class="max-w-[35%] shrink-0 truncate text-[11px] text-muted-foreground">{{ source }}</span>
      <span class="h-px flex-1 bg-border" />
    </h2>
    <!-- More sits beside the clamped text, so a long summary or large text can never hide it. -->
    <div v-if="about" data-discover-about class="-mt-1 mb-2 flex max-w-prose items-end gap-1.5 text-xs text-muted-foreground">
      <p data-discover-about-text class="line-clamp-2 min-w-0">{{ about }}</p>
      <RouterLink
        v-if="header.kind === 'award' && header.about"
        :to="showAll"
        class="shrink-0 rounded-sm font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('recommendations.picks.header.moreAbout', { award: awardName })"
      >
        {{ t('recommendations.awards.more') }}
      </RouterLink>
    </div>
    <div v-if="viewMode === 'grid'" ref="rail" class="flex pb-2" :style="{ gap: `${gridGap}px` }">
      <DiscoverCard
        v-for="book in shown"
        :key="book.workKey"
        :book="book"
        :square="square"
        :eager="eager"
        :show-reason="showReason"
        :row="cardRow"
        :show-sentiment="header.kind === 'highly_recommended'"
        :style="{ width: `${coverWidth}px` }"
        :can-request="canRequest"
        :busy="busy"
        :pending="pending"
        @detail="handleDetail"
        @request="handleRequest"
      />
    </div>
    <div v-else class="[column-gap:0.875rem] @[40rem]/page:columns-2">
      <DiscoverIndexRow
        v-for="book in shown"
        :key="book.workKey"
        :book="book"
        :square="square"
        :eager="eager"
        :density="rowDensity"
        :row="cardRow"
        :show-sentiment="header.kind === 'highly_recommended'"
        :can-request="canRequest"
        :busy="busy"
        :pending="pending"
        @detail="handleDetail"
        @request="handleRequest"
      />
    </div>
    <RouterLink
      v-if="header.total > shown.length"
      :to="showAll"
      class="mt-2 inline-flex min-h-8 items-center rounded-sm text-xs font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {{ t('recommendations.browse.showAll', { count: formatNumber(header.total) }) }}
    </RouterLink>
  </section>
</template>
