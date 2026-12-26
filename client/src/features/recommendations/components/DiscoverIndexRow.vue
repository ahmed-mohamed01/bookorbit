<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverItem, TableDensity } from '@bookorbit/types'
import { useDiscoverSentimentLine } from '../composables/useDiscoverSentimentLine'
import { useDiscoverLabels, type CardRow } from '../composables/useDiscoverLabels'
import { isAwardWinner } from '../lib/discover-awards'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverCover from './DiscoverCover.vue'

const props = defineProps<{
  book: DiscoverItem
  square: boolean
  eager?: boolean
  density: TableDensity
  showSentiment?: boolean
  /** The row the book sits in, so its line leaves out what the row's heading already says. */
  row?: CardRow
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{ detail: [book: DiscoverItem, trigger: HTMLElement]; request: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText, cardReason, rowGivesReason, signalText } = useDiscoverLabels()
const authors = computed(() => authorsText(props.book.authors))
const why = computed(() => {
  const { reason, signals } = props.book
  // Highly recommended names its awards and lists, which say more than the one result.
  const text = cardReason(props.book, props.row)
  if (text || rowGivesReason(props.book, props.row)) return text
  if (reason?.kind === 'award') return t(reason.result === 'winner' ? 'recommendations.winner' : 'recommendations.awards.nominee')
  return signals?.[0] ? signalText(signals[0]) : null
})
const winner = computed(() => isAwardWinner(props.book))
const detailLabel = computed(() => {
  const label = t(winner.value ? 'recommendations.winnerDetails' : 'recommendations.bookDetails', { title: props.book.title })
  return props.book.read ? t('recommendations.picks.withRead', { label }) : label
})
const sentiment = useDiscoverSentimentLine(() => (props.showSentiment ? props.book.sentiment : undefined), t)

const densities: Record<TableDensity, string> = { compact: 'py-1', comfortable: 'py-2', roomy: 'py-3' }

function handleDetail(event: MouseEvent) {
  emit('detail', props.book, event.currentTarget as HTMLElement)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}
</script>

<template>
  <article class="flex break-inside-avoid items-center gap-2.5 border-b border-border/65" :class="densities[density]">
    <button
      type="button"
      :data-discover-work="book.workKey"
      :aria-label="detailLabel"
      class="group flex min-w-0 flex-1 items-center gap-2.5 rounded-sm text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="handleDetail"
    >
      <DiscoverCover :book="book" :square="square" :eager="eager" class="w-9" flat />
      <span class="min-w-0">
        <span class="block truncate text-[13px] font-semibold group-hover:underline" :title="book.title">{{ book.title }}</span>
        <span v-if="authors" class="block truncate text-xs text-muted-foreground" :title="authors">{{ authors }}</span>
        <span v-if="why" class="block truncate text-xs text-muted-foreground" :title="why">{{ why }}</span>
        <span v-if="sentiment" class="block text-xs text-muted-foreground">{{ sentiment }}</span>
      </span>
    </button>
    <span v-if="book.read" data-discover-read class="shrink-0 text-xs font-medium text-muted-foreground">{{ t('recommendations.picks.read') }}</span>
    <DiscoverBookAction
      :book="book"
      :can-request="canRequest"
      :busy="busy"
      :submitting="pending === book.workKey"
      library-label
      fixed-width
      @request="handleRequest"
    />
  </article>
</template>
