<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DiscoverItem, DiscoverReddit } from '@bookorbit/types'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import DiscoverCover from './DiscoverCover.vue'

/** A row of the books Reddit names beside this one, edge to edge in its card. */
defineProps<{ books: DiscoverReddit['alsoLiked'] }>()
const emit = defineEmits<{ open: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText } = useDiscoverLabels()

function openBook(book: DiscoverItem) {
  emit('open', book)
}
</script>

<template>
  <ul class="-mx-3.5 flex gap-3 overflow-x-auto px-3.5 pb-2">
    <li v-for="entry in books" :key="entry.book.workKey" class="w-22 shrink-0">
      <button
        type="button"
        class="flex w-full cursor-pointer flex-col gap-1.5 rounded-sm text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        data-also-liked
        @click="openBook(entry.book)"
      >
        <DiscoverCover :book="entry.book" :square="false" class="w-full" flat natural />
        <span class="wrap-anywhere">
          <span class="line-clamp-2 text-[13px] leading-snug font-medium">{{ entry.book.title }}</span>
          <span class="line-clamp-1 text-xs text-muted-foreground">{{ authorsText(entry.book.authors) }}</span>
          <span class="block text-xs text-muted-foreground">{{ t('recommendations.opinions.threadCount', { count: entry.threads }) }}</span>
        </span>
      </button>
    </li>
  </ul>
</template>
