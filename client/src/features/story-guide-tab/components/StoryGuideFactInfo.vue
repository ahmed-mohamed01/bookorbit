<script setup lang="ts">
import { Info } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { FactInfo } from '../lib/story-guide-series'

defineProps<{ info: FactInfo }>()
const { t } = useI18n()
</script>

<template>
  <Popover>
    <PopoverTrigger as-child>
      <button
        type="button"
        class="-my-1 ms-0.5 inline-flex size-6 items-center justify-center rounded align-middle text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('book.detail.storyGuideTab.profile.factInfo.open')"
        data-testid="story-guide-fact-info"
      >
        <Info class="size-3.5" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="start" class="w-72 max-w-[calc(100vw-2rem)] space-y-2.5 p-3 text-xs/[1.45]" data-testid="story-guide-fact-info-box">
      <div v-if="info.cause">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.cause') }}</p>
        <p>{{ info.cause.text }}</p>
        <p v-if="info.cause.where" class="text-muted-foreground">{{ info.cause.where }}</p>
      </div>
      <div v-if="info.first">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.first') }}</p>
        <p class="text-muted-foreground">{{ info.first }}</p>
      </div>
      <div v-if="info.again">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.again') }}</p>
        <p v-for="place in info.again" :key="place" class="text-muted-foreground">{{ place }}</p>
      </div>
    </PopoverContent>
  </Popover>
</template>
