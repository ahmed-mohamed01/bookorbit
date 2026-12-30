<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Trophy } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { fittedCoverFrameStyle } from '@/features/book/lib/cover-aspect-ratio'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'
import { httpsCoverUrl } from '../lib/discover-books'

type CoverBook = Pick<DiscoverItem, 'title' | 'authors'> &
  Partial<Pick<DiscoverItem, 'coverUrl' | 'subtitle' | 'seriesName' | 'seriesIndex' | 'workKey' | 'audibleId'>>

type CoverSlot = 'square' | 'portrait' | 'row'

const SLOT_SHAPES: Record<CoverSlot, { ratio: number; aspect: string }> = {
  square: { ratio: 1, aspect: 'aspect-square' },
  portrait: { ratio: 2 / 3, aspect: 'aspect-2/3' },
  row: { ratio: 5 / 6, aspect: 'aspect-[5/6]' },
}

const props = withDefaults(
  defineProps<{
    book: CoverBook
    shape?: CoverSlot
    bookId?: number
    eager?: boolean
    winner?: boolean
    read?: boolean
    flat?: boolean
    natural?: boolean
    local?: boolean
  }>(),
  { shape: 'portrait' },
)
const { t } = useI18n()
const { coverUrl } = useCoverVersions()
const failedSrc = ref<string | null>(null)
const src = computed(() => {
  if (props.bookId) return coverUrl(props.bookId)
  const source = props.book.coverUrl
  if (props.local && source?.startsWith('/api/v1/')) return source
  return httpsCoverUrl(source ?? null, true)
})
const showImage = computed(() => src.value !== null && src.value !== failedSrc.value)
// The slot is reserved up front; once the art loads, the frame shrinks to the art's own ratio so no grey shows around it.
const loadedRatio = ref<{ src: string; ratio: number } | null>(null)
const fitted = computed(() => (loadedRatio.value && loadedRatio.value.src === src.value ? loadedRatio.value.ratio : null))
const coverShape = computed(() => SLOT_SHAPES[props.shape])
// A row holds the likely art shape on its bottom edge until the cover loads, so cards never move.
const likelyShape = computed(() => (props.book.audibleId ? SLOT_SHAPES.square : SLOT_SHAPES.portrait))
const frameRatio = computed(() => fitted.value ?? (props.shape === 'row' ? likelyShape.value.ratio : null))
const frameAlign = computed(() => (props.shape === 'row' || props.natural ? 'bottom' : 'center'))
const frameStyle = computed(() => fittedCoverFrameStyle(frameRatio.value, coverShape.value.ratio, frameAlign.value))
const slotMuted = computed(() => props.shape !== 'row' && !fitted.value)
const placeholderAudio = computed(() => (props.shape === 'row' ? !!props.book.audibleId : props.shape === 'square'))

function handleError(event: Event) {
  if (event.currentTarget instanceof HTMLImageElement) failedSrc.value = event.currentTarget.getAttribute('src')
}

function handleLoad(event: Event) {
  const img = event.currentTarget
  // Amazon answers a missing cover with a wide "No image available" picture; show our own placeholder instead.
  if (img instanceof HTMLImageElement && img.naturalWidth > img.naturalHeight * 1.25) {
    failedSrc.value = img.getAttribute('src')
    return
  }
  if (img instanceof HTMLImageElement && img.naturalWidth > 0 && img.naturalHeight > 0 && src.value) {
    loadedRatio.value = { src: src.value, ratio: img.naturalWidth / img.naturalHeight }
  }
}
</script>

<template>
  <span
    class="relative block shrink-0 rounded-sm"
    :class="[coverShape.aspect, slotMuted ? 'bg-muted' : '']"
    data-discover-cover-slot
    :aria-hidden="$slots.cover ? undefined : true"
  >
    <span class="absolute block overflow-hidden rounded-sm bg-muted" :class="flat ? '' : 'shadow-md'" :style="frameStyle" data-discover-cover-frame>
      <img
        v-if="showImage && src"
        :key="src"
        :src="src"
        alt=""
        :loading="eager ? 'eager' : 'lazy'"
        decoding="async"
        referrerpolicy="no-referrer"
        class="absolute inset-0 size-full object-cover"
        @load="handleLoad"
        @error="handleError"
      />
      <BookCoverPlaceholder
        v-else
        :title="book.title"
        :authors="book.authors"
        :subtitle="book.subtitle"
        :series-name="book.seriesName"
        :series-index="book.seriesIndex"
        :is-audio="placeholderAudio"
        :seed="book.workKey ?? String(bookId ?? book.title)"
      />
      <span
        v-if="winner"
        data-discover-cover-badge
        class="absolute top-1.5 start-1.5 inline-flex items-center gap-1 rounded-md bg-cover-chip px-1.5 py-1 text-[11px] leading-none font-semibold text-cover-chip-foreground"
      >
        <Trophy :size="11" />
        <template v-if="!read">{{ t('recommendations.winner') }}</template>
      </span>
      <span
        v-if="read"
        data-discover-read
        data-discover-cover-badge
        class="absolute end-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-cover-chip px-1.5 py-1 text-[11px] leading-none font-semibold text-cover-chip-foreground"
      >
        <Check :size="11" />
        {{ t('recommendations.picks.read') }}
      </span>
      <slot name="cover" />
    </span>
  </span>
</template>
