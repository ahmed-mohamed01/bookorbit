<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverItem } from '@bookorbit/types'
import { useDiscoverSentimentLine } from '../composables/useDiscoverSentimentLine'
import { useDiscoverLabels, type CardRow } from '../composables/useDiscoverLabels'
import { isAwardWinner } from '../lib/discover-awards'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverCover from './DiscoverCover.vue'

const props = defineProps<{
  book?: DiscoverItem
  square?: boolean
  eager?: boolean
  showReason?: boolean
  /** The row the card sits in, so its line leaves out what the row's heading already says. */
  row?: CardRow
  showSentiment?: boolean
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{ detail: [book: DiscoverItem, trigger: HTMLElement]; request: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText, cardReason } = useDiscoverLabels()
const authors = computed(() => (props.book ? authorsText(props.book.authors) : ''))
const winner = computed(() => !!props.book && isAwardWinner(props.book))
const detailLabel = computed(() => {
  if (!props.book) return ''
  const label = t(winner.value ? 'recommendations.winnerDetails' : 'recommendations.bookDetails', { title: props.book.title })
  return props.book.read ? t('recommendations.picks.withRead', { label }) : label
})
const like = computed(() => (props.showReason && props.book ? cardReason(props.book, props.row) : null))

const sentiment = useDiscoverSentimentLine(() => (props.showSentiment ? props.book?.sentiment : undefined), t)

function handleDetail(event: MouseEvent) {
  if (props.book) emit('detail', props.book, event.currentTarget as HTMLElement)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}
</script>

<template>
  <article class="flex shrink-0 flex-col" :class="square ? 'w-[190px]' : 'w-[127px]'">
    <template v-if="book">
      <button
        type="button"
        class="block w-full cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-safe:transition-transform motion-safe:hover:-translate-y-0.5"
        :data-discover-work="book.workKey"
        :aria-label="detailLabel"
        @click="handleDetail"
      >
        <DiscoverCover :book="book" :square="square ?? false" :eager="eager" :winner="winner" :read="book.read" />
      </button>
      <p class="mt-2.5 truncate text-[13px] leading-[18px] font-semibold" :title="book.title">{{ book.title }}</p>
      <p class="min-h-[17px] truncate text-xs leading-[17px] text-muted-foreground" :title="authors">{{ authors }}</p>
      <p v-if="showReason" class="min-h-[17px] truncate text-xs leading-[17px] text-muted-foreground" :title="like ?? undefined">{{ like }}</p>
      <p v-if="showSentiment" class="min-h-[17px] truncate text-[11px] leading-[17px] text-muted-foreground" :title="sentiment ?? undefined">
        {{ sentiment }}
      </p>
      <DiscoverBookAction
        :book="book"
        :can-request="canRequest"
        :busy="busy"
        :submitting="pending === book.workKey"
        class="mt-2 w-full"
        @request="handleRequest"
      />
    </template>
    <template v-else>
      <span aria-hidden="true" class="aspect-2/3 w-full rounded-sm bg-muted" />
      <span aria-hidden="true" class="mt-3 h-3 w-4/5 rounded bg-muted" />
      <span aria-hidden="true" class="mt-2 h-2.5 w-3/5 rounded bg-muted" />
    </template>
  </article>
</template>
