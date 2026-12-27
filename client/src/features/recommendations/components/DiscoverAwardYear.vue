<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RotateCcw } from '@lucide/vue'
import type { DiscoverAwardId, DiscoverAwardYearSummary, DiscoverItem } from '@bookorbit/types'
import { formatConjunctionList } from '@/i18n/formatters'
import { awardBookSlots } from '../lib/discover-awards'
import { awardIcon } from '../lib/discover-award-icons'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverCard from './DiscoverCard.vue'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverSaveButton from './DiscoverSaveButton.vue'

const props = defineProps<{
  awardId: DiscoverAwardId | null
  awardTitle?: string
  saved?: true
  summary: DiscoverAwardYearSummary
  books: DiscoverItem[]
  winnersOnly: boolean
  canRequest: boolean
  busy: boolean
  pending: string | null
  failed: boolean
  retryBusy: boolean
  displayedBook: (book: DiscoverItem) => DiscoverItem
}>()
const emit = defineEmits<{ detail: [year: number, book: DiscoverItem, trigger: HTMLElement]; request: [book: DiscoverItem]; retry: [year: number] }>()
const { t } = useI18n()
const icon = computed(() => awardIcon(props.awardId))
const slots = computed(() => awardBookSlots(props.summary, props.books.map(props.displayedBook), props.winnersOnly))

function winnerLabel(book: DiscoverItem) {
  const label = t('recommendations.winnerDetails', { title: book.title })
  return book.read ? t('recommendations.picks.withRead', { label }) : label
}

function handleDetail(book: DiscoverItem, trigger: HTMLElement) {
  emit('detail', props.summary.year, book, trigger)
}

function handleWinner(book: DiscoverItem, event: MouseEvent) {
  handleDetail(book, event.currentTarget as HTMLElement)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleRetry() {
  emit('retry', props.summary.year)
}
</script>

<template>
  <section :data-award-year="summary.year" :aria-labelledby="`award-year-${summary.year}`" class="min-w-0 space-y-3 pt-3 pb-6">
    <div class="flex h-11 items-center justify-between gap-2">
      <h2
        :id="`award-year-${summary.year}`"
        tabindex="-1"
        class="rounded-sm text-lg font-bold tabular-nums focus-visible:ring-2 focus-visible:ring-ring"
      >
        {{ summary.year }}
      </h2>
      <button
        v-if="failed"
        type="button"
        :disabled="retryBusy"
        class="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        :aria-label="t('recommendations.awards.retryYearLabel', { year: summary.year })"
        @click="handleRetry"
      >
        <RotateCcw :size="14" aria-hidden="true" />
        {{ t('recommendations.awards.retryYear', { year: summary.year }) }}
      </button>
      <DiscoverSaveButton
        v-if="awardId && awardTitle"
        :item="{ id: `award:${awardId}:${summary.year}`, title: `${awardTitle} ${summary.year}`, saved }"
      />
    </div>
    <ul v-if="slots.winners.length" class="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
      <li
        v-for="(book, index) in slots.winners"
        :key="index"
        :aria-hidden="book ? undefined : true"
        class="flex h-[9.25rem] min-w-0 items-center gap-3 rounded-xl border border-warning/50 bg-warning/8 p-3 sm:gap-4"
      >
        <template v-if="book">
          <button
            type="button"
            class="grid h-full min-w-0 flex-1 cursor-pointer grid-cols-[5rem_minmax(0,1fr)] grid-rows-[auto_auto_1fr] gap-x-3 rounded-sm text-start focus-visible:ring-2 focus-visible:ring-ring sm:gap-x-4"
            :aria-label="winnerLabel(book)"
            @click="handleWinner(book, $event)"
          >
            <DiscoverCover :book="book" :square="false" :read="book.read" class="row-span-3 w-20" />
            <span class="flex items-center gap-1.5 text-xs font-semibold text-warning">
              <component :is="icon" :size="15" aria-hidden="true" />
              {{ t('recommendations.winner') }}
            </span>
            <span class="line-clamp-2 text-sm leading-5 font-semibold wrap-anywhere" :title="book.title">{{ book.title }}</span>
            <span class="truncate text-xs leading-4 text-muted-foreground" :title="formatConjunctionList(book.authors)">
              {{ formatConjunctionList(book.authors) }}
            </span>
          </button>
          <DiscoverBookAction
            :book="book"
            :can-request="canRequest"
            :busy="busy"
            :submitting="pending === book.workKey"
            class="self-end"
            @request="handleRequest"
          />
        </template>
        <template v-else>
          <span class="aspect-2/3 w-20 shrink-0 rounded-sm bg-muted" />
          <span class="space-y-2 self-start">
            <span class="block h-3 w-28 rounded bg-muted" />
            <span class="block h-2.5 w-20 rounded bg-muted" />
          </span>
        </template>
      </li>
    </ul>
    <div v-if="slots.nominees.length">
      <h3 class="mb-2 text-sm font-medium text-muted-foreground">{{ t('recommendations.awards.nominees') }}</h3>
      <ul class="grid grid-cols-[repeat(auto-fill,127px)] justify-between gap-x-2 gap-y-3 sm:justify-start sm:gap-x-5">
        <li v-for="(book, index) in slots.nominees" :key="index" :aria-hidden="book ? undefined : true" class="h-72">
          <DiscoverCard :book="book" :can-request="canRequest" :busy="busy" :pending="pending" @detail="handleDetail" @request="handleRequest" />
        </li>
      </ul>
    </div>
  </section>
</template>
