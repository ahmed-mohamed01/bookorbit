<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DiscoverFeedView } from '../lib/discover-feed'

defineProps<{ view: DiscoverFeedView }>()
const emit = defineEmits<{ change: [view: DiscoverFeedView] }>()
const { t } = useI18n()
const tabs = ['for_you', 'lists', 'saved'] as const

function handleView(view: DiscoverFeedView) {
  emit('change', view)
}
</script>

<template>
  <div class="flex min-w-0 border-b border-border" role="tablist" :aria-label="t('recommendations.feed.views')">
    <button
      v-for="option in tabs"
      :key="option"
      type="button"
      role="tab"
      :aria-selected="option === view"
      data-discover-view
      class="inline-flex cursor-pointer items-center justify-center text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :class="[
        'min-h-9 shrink-0 border-b-2 px-3 font-medium max-[699px]:min-h-11 max-[699px]:flex-1',
        option === view ? 'border-primary font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
      ]"
      @click="handleView(option)"
    >
      <template v-if="option === 'lists'">
        <span class="min-[700px]:hidden">{{ t('recommendations.v14.groups.lists') }}</span>
        <span class="max-[699px]:hidden">{{ t('recommendations.feed.view.lists') }}</span>
      </template>
      <template v-else>{{ t(`recommendations.feed.view.${option}`) }}</template>
    </button>
  </div>
</template>
