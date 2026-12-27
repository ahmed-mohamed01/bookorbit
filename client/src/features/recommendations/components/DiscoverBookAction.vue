<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Clock } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { discoverBookAction } from '../lib/discover-book-action'
import DiscoverSaveButton from './DiscoverSaveButton.vue'
import DiscoverRequestButton from './DiscoverRequestButton.vue'

const props = defineProps<{
  book: DiscoverItem
  canRequest: boolean
  busy: boolean
  submitting: boolean
  fixedWidth?: boolean
  standalone?: boolean
}>()
const emit = defineEmits<{ request: [book: DiscoverItem] }>()
const { t } = useI18n()
// List rows give every state one width (sized for "In library") so buttons align and labels can change without shifting.
const widthClass = computed(() => (props.fixedWidth ? 'w-[clamp(4.5rem,24vw,7rem)]' : ''))
const action = computed(() => discoverBookAction(props.book, props.canRequest))

function handleRequest() {
  emit('request', props.book)
}
</script>

<template>
  <div class="flex shrink-0 flex-wrap items-center gap-1.5" :class="standalone && !fixedWidth && '[&>*]:w-full'">
    <RouterLink
      v-if="action?.kind === 'open'"
      :to="{ name: 'book-detail', params: { bookId: action.bookId } }"
      :aria-label="t('recommendations.openBook', { title: book.title })"
      :class="widthClass"
      class="inline-flex h-8 border border-border px-2 text-xs font-medium hover:bg-muted [@media(pointer:coarse)]:min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-md whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <BookOpen :size="15" aria-hidden="true" />
      {{ t('recommendations.open') }}
    </RouterLink>
    <button
      v-else-if="action?.kind === 'requested'"
      type="button"
      disabled
      :class="widthClass"
      class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-warning/35 bg-warning/8 px-2 text-xs font-medium whitespace-nowrap text-foreground [@media(pointer:coarse)]:min-h-11"
    >
      <Clock :size="15" class="text-warning" aria-hidden="true" />
      {{ t('recommendations.requested') }}
    </button>
    <DiscoverRequestButton
      v-else-if="action?.kind === 'request'"
      :class="widthClass"
      :accessible-name="t(action.labelKey, { title: book.title })"
      :disabled="busy"
      :submitting="submitting"
      @request="handleRequest"
    />
    <DiscoverSaveButton v-if="!standalone" :item="book" />
  </div>
</template>
