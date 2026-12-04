<script setup lang="ts">
import { BookOpen } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import type { FactPlace } from '../lib/story-guide-series'

defineProps<{ place: FactPlace; to?: RouteLocationRaw }>()
const { t } = useI18n()
</script>

<template>
  <p class="text-muted-foreground">
    <RouterLink
      v-if="to"
      :to="to"
      class="inline-flex items-center gap-1 rounded-sm text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      :aria-label="t('book.detail.storyGuideTab.profile.factInfo.peek', { place: place.label })"
      data-testid="story-guide-fact-place-link"
    >
      {{ place.label }}
      <BookOpen class="size-3 shrink-0" aria-hidden="true" />
    </RouterLink>
    <template v-else>{{ place.label }}</template>
  </p>
</template>
