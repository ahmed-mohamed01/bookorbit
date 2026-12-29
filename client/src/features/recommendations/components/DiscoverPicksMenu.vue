<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown } from '@lucide/vue'
import type { DiscoverTaste } from '@bookorbit/types'
import BrowsePanel from '@/components/browse-header/BrowsePanel.vue'
import { barButton } from '@/components/browse-header/browse-header'
import { cn } from '@/lib/utils'

defineProps<{
  open: boolean
  reviews: boolean | null | undefined
  reviewsBusy: boolean
  tastes: DiscoverTaste[]
  pending: ReadonlySet<string>
}>()

const emit = defineEmits<{ 'update:open': [value: boolean]; toggleReviews: []; toggleTaste: [id: string] }>()
const { t } = useI18n()
const reviewsHelp = useId()
const row =
  'flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 text-start text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:opacity-60'

function handleOpen(value: boolean) {
  emit('update:open', value)
}

function handleReviews() {
  emit('toggleReviews')
}

function handleTaste(id: string) {
  emit('toggleTaste', id)
}
</script>

<template>
  <BrowsePanel :open="open" :title="t('recommendations.taste.picks')" phone-sheet content-class="w-72 p-1.5" @update:open="handleOpen">
    <template #trigger>
      <button type="button" :class="cn(barButton, 'max-md:hidden')">
        {{ t('recommendations.taste.picks') }}
        <ChevronDown :size="13" class="-ms-0.5 text-muted-foreground" aria-hidden="true" />
      </button>
    </template>
    <div class="max-h-[min(70vh,32rem)] overflow-y-auto max-sm:px-3 max-sm:pt-1">
      <template v-if="reviews !== undefined">
        <button
          v-if="reviews !== null"
          type="button"
          role="switch"
          :aria-checked="reviews"
          :aria-disabled="reviewsBusy"
          :aria-describedby="reviewsHelp"
          :class="row"
          @click="handleReviews"
        >
          {{ t('recommendations.taste.reviews') }}
          <Check v-if="reviews" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
        </button>
        <p v-else role="status" class="px-2 pt-2 text-sm text-muted-foreground">{{ t('recommendations.taste.reviewsUnavailable') }}</p>
        <p :id="reviewsHelp" class="px-2 pb-3 text-xs text-muted-foreground">{{ t('recommendations.taste.reviewsHelp') }}</p>
      </template>
      <div v-if="tastes.length" class="border-t border-border pt-1">
        <button
          v-for="taste in tastes"
          :key="taste.id"
          type="button"
          role="switch"
          :aria-checked="!taste.hidden"
          :aria-disabled="pending.has(taste.id)"
          :class="row"
          @click="handleTaste(taste.id)"
        >
          <span class="min-w-0 wrap-anywhere first-letter:uppercase">{{ taste.name }}</span>
          <Check v-if="!taste.hidden" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
        </button>
      </div>
    </div>
  </BrowsePanel>
</template>
