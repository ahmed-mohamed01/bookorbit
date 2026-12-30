<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { useStoryGuidePlaceOpener } from '../composables/useStoryGuidePeek'
import type { FactPlace } from '../lib/story-guide-series'

const props = defineProps<{ place: FactPlace; to?: RouteLocationRaw }>()
const { t } = useI18n()
const openPlace = useStoryGuidePlaceOpener()
const label = computed(() =>
  t(openPlace ? 'book.detail.storyGuideTab.reader.goTo' : 'book.detail.storyGuideTab.profile.factInfo.peek', { place: props.place.label }),
)

/** Runs in the capture phase so a handled place is prevented before RouterLink navigates. */
function handleClick(event: MouseEvent) {
  if (!props.to || !openPlace || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button) return
  if (openPlace(props.to)) event.preventDefault()
}
</script>

<template>
  <p class="text-muted-foreground">
    <span v-if="to" @click.capture="handleClick">
      <RouterLink
        :to="to"
        class="inline-flex items-center gap-1 rounded-sm text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="label"
        data-testid="story-guide-fact-place-link"
      >
        <span class="min-w-0">{{ place.label }}</span>
        <BookOpen class="size-3 shrink-0" aria-hidden="true" />
      </RouterLink>
    </span>
    <template v-else>{{ place.label }}</template>
  </p>
</template>
