<script setup lang="ts">
// Finds the BookOrbit book an Audiobookshelf item belongs to.
import { onUnmounted, ref } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { Loader2, Search } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { searchAudiobookshelfLinkCandidates, type BookSearchOption } from '../api/audiobookshelf.api'

const TEXT = 'settings.integrations.audiobookshelf.books.'
const props = defineProps<{ itemId: string; disabled: boolean }>()
const emit = defineEmits<{ pick: [bookId: number]; cancel: [] }>()
const { t } = useI18n()

const query = ref('')
const results = ref<BookSearchOption[] | null>(null)
const searching = ref(false)
const error = ref<string | null>(null)
let requestId = 0

async function runSearch(): Promise<void> {
  const wanted = query.value.trim()
  const current = ++requestId
  error.value = null
  if (!wanted) {
    results.value = null
    searching.value = false
    return
  }
  searching.value = true
  try {
    const found = await searchAudiobookshelfLinkCandidates(wanted)
    if (current === requestId) results.value = found
  } catch (err) {
    if (current === requestId) error.value = err instanceof Error ? err.message : t(`${TEXT}actionFailed`)
  } finally {
    if (current === requestId) searching.value = false
  }
}

const search = useDebounceFn(runSearch, 250)

function handleInput(event: Event): void {
  query.value = (event.target as HTMLInputElement).value
  void search()
}

function pick(bookId: number): void {
  emit('pick', bookId)
}

function cancel(): void {
  emit('cancel')
}

onUnmounted(() => {
  requestId++
})
</script>

<template>
  <div class="space-y-2 rounded-md border border-border bg-background p-3">
    <label :for="`book-search-${props.itemId}`" class="settings-label">{{ t(`${TEXT}pick`) }}</label>
    <div class="relative">
      <Loader2 v-if="searching" class="absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden="true" />
      <Search v-else class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        :id="`book-search-${props.itemId}`"
        type="search"
        class="settings-control ps-8"
        :value="query"
        :placeholder="t(`${TEXT}pickPlaceholder`)"
        @input="handleInput"
        @keydown.enter.prevent
      />
    </div>
    <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
    <p v-else-if="results?.length === 0" role="status" class="text-xs text-muted-foreground">{{ t(`${TEXT}pickNone`) }}</p>
    <ul v-else-if="results" class="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border">
      <li v-for="option in results" :key="option.id">
        <button
          type="button"
          class="flex w-full flex-col px-3 py-2 text-start hover:bg-muted/60 disabled:opacity-50"
          :disabled="props.disabled"
          data-testid="abs-pick-book"
          @click="pick(option.id)"
        >
          <span class="text-sm font-medium">{{ option.title ?? t(`${TEXT}untitled`) }}</span>
          <span class="text-xs text-muted-foreground">{{ option.authors.join(', ') || t(`${TEXT}unknownAuthor`) }} · {{ option.libraryName }}</span>
        </button>
      </li>
    </ul>
    <Button variant="ghost" size="sm" type="button" @click="cancel">{{ t('common.cancel') }}</Button>
  </div>
</template>
