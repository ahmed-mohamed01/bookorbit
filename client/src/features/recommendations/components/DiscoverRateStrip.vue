<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverRateBook } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import DiscoverCover from './DiscoverCover.vue'

defineProps<{ books: DiscoverRateBook[] }>()
const emit = defineEmits<{ submit: [bookId: number, rating: number | null] }>()
const { t } = useI18n()
const headingId = useId()

function handleRate(bookId: number, rating: number | null) {
  if (rating !== null) emit('submit', bookId, rating)
}

function handleSkip(bookId: number) {
  emit('submit', bookId, null)
}
</script>

<template>
  <section :aria-labelledby="headingId" class="@container min-w-0 rounded-lg border border-border bg-card/60 px-2 py-2">
    <h2 :id="headingId" class="text-sm font-semibold">{{ t('recommendations.picks.rateFinished') }}</h2>
    <ul class="mt-1 grid grid-cols-[repeat(auto-fill,minmax(min(100%,27rem),1fr))] gap-x-3">
      <li v-for="book in books" :key="book.bookId" class="flex min-w-0 items-center gap-2">
        <DiscoverCover :book="book" :book-id="book.bookId" :square="false" eager class="h-9 w-6 shrink-0" />
        <p class="min-w-0 flex-1 truncate text-[13px] font-medium" :title="book.title">{{ book.title }}</p>
        <PersonalRatingStars
          :rating="null"
          interactive
          :size="28"
          :aria-label="t('recommendations.picks.rateBook', { title: book.title })"
          class="shrink-0 @sm:[&>span]:min-w-11 [&>span]:min-h-11"
          @rate="handleRate(book.bookId, $event)"
        />
        <button
          type="button"
          class="min-h-11 min-w-11 shrink-0 cursor-pointer rounded-md px-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :aria-label="t('recommendations.picks.skipBook', { title: book.title })"
          @click="handleSkip(book.bookId)"
        >
          {{ t('recommendations.picks.skip') }}
        </button>
      </li>
    </ul>
  </section>
</template>
