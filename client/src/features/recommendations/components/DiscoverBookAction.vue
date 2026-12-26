<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Clock } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { activeRequestId, bookState, ownedBookId } from '../lib/discover-books'
import DiscoverRequestButton from './DiscoverRequestButton.vue'

const props = defineProps<{
  book: DiscoverItem
  canRequest: boolean
  busy: boolean
  submitting: boolean
  libraryLabel?: boolean
  fixedWidth?: boolean
}>()
const emit = defineEmits<{ request: [book: DiscoverItem] }>()
const { t } = useI18n()
// List rows give every state one width (sized for "In library") so buttons align and labels can change without shifting.
const widthClass = computed(() => (props.fixedWidth ? 'w-28' : ''))
const id = computed(() => ownedBookId(props.book))
const state = computed(() => bookState(props.book))
const requestLabel = computed(() => {
  const { title, ebook, audiobook } = props.book
  if (activeRequestId(ebook) !== null) return t('recommendations.requestAudiobook', { title })
  if (activeRequestId(audiobook) !== null) return t('recommendations.requestEbook', { title })
  return t('recommendations.requestBook', { title })
})

function handleRequest() {
  emit('request', props.book)
}
</script>

<template>
  <RouterLink
    v-if="id !== null"
    :to="{ name: 'book-detail', params: { bookId: id } }"
    :aria-label="t('recommendations.openBook', { title: book.title })"
    :class="widthClass"
    class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium whitespace-nowrap hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
  >
    <BookOpen :size="13" aria-hidden="true" />
    {{ t(libraryLabel ? 'recommendations.inLibrary' : 'recommendations.open') }}
  </RouterLink>
  <span
    v-else-if="state === 'requested'"
    :class="widthClass"
    class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/8 px-2 text-xs font-medium whitespace-nowrap text-foreground [@media(pointer:coarse)]:min-h-11"
  >
    <Clock :size="13" class="text-amber-600 dark:text-amber-400" aria-hidden="true" />
    {{ t('recommendations.requested') }}
  </span>
  <DiscoverRequestButton
    v-else-if="canRequest"
    :class="widthClass"
    :accessible-name="requestLabel"
    :disabled="busy"
    :submitting="submitting"
    @request="handleRequest"
  />
</template>
