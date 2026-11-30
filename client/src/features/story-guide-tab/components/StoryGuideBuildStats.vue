<script setup lang="ts">
import { computed } from 'vue'
import { Clock, Coins } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ForkStoryGuideBuildStats } from '@bookorbit/types'
import { storyGuideBuildStatsView } from '../lib/story-guide-build-stats'

const props = defineProps<{ build: ForkStoryGuideBuildStats }>()
const { t } = useI18n()
const view = computed(() => storyGuideBuildStatsView(props.build))
</script>

<template>
  <span class="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums" data-testid="story-guide-build-stats">
    <span class="inline-flex items-center gap-1" :title="view.timeNote ?? undefined" data-testid="story-guide-build-time">
      <Clock class="size-3 shrink-0" aria-hidden="true" />
      <span class="sr-only">{{ t('book.detail.storyGuideTab.buildStats.timeLabel') }}</span>
      <span class="text-foreground">{{ view.time }}</span>
    </span>
    <span v-if="view.cost" class="inline-flex items-center gap-1" data-testid="story-guide-build-cost">
      <Coins class="size-3 shrink-0" aria-hidden="true" />
      <span class="sr-only">{{ t('book.detail.storyGuideTab.buildStats.costLabel') }}</span>
      <span class="text-foreground">{{ view.cost }}</span>
    </span>
  </span>
</template>
