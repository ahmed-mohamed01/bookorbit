<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown } from '@lucide/vue'
import type { DiscoverAwardId, DiscoverBrowseSettings, DiscoverBrowseSource } from '@bookorbit/types'
import BrowsePanel from '@/components/browse-header/BrowsePanel.vue'
import { barButton, barButtonOn } from '@/components/browse-header/browse-header'
import { formatNumber } from '@/i18n/formatters'
import { cn } from '@/lib/utils'

const props = defineProps<{
  sources: readonly DiscoverBrowseSource[]
  awards: readonly DiscoverAwardId[]
  settings: DiscoverBrowseSettings | null
  open?: boolean
}>()

const emit = defineEmits<{
  toggleSource: [source: DiscoverBrowseSource]
  toggleAward: [award: DiscoverAwardId]
  'update:open': [value: boolean]
}>()
const { t } = useI18n()

function awardEnabled(award: DiscoverAwardId) {
  return !props.settings?.sourcesOff.includes('awards') && !props.settings?.awardsOff.includes(award)
}

function sourceOn(source: DiscoverBrowseSource) {
  return source === 'awards' ? props.awards.some(awardEnabled) : !props.settings?.sourcesOff.includes(source)
}

const onCount = computed(() => props.sources.filter(sourceOn).length)
const filtered = computed(() => onCount.value < props.sources.length || props.awards.some((award) => !awardEnabled(award)))

function handleSource(source: DiscoverBrowseSource) {
  emit('toggleSource', source)
}

function handleAward(award: DiscoverAwardId) {
  emit('toggleAward', award)
}

function handleOpen(value: boolean) {
  emit('update:open', value)
}

const row =
  'flex min-h-9 w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2 text-start text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11'
</script>

<template>
  <BrowsePanel :open="open" :title="t('recommendations.browse.sourcesLabel')" phone-sheet content-class="w-64 p-1.5" @update:open="handleOpen">
    <template #trigger>
      <button
        type="button"
        :disabled="!sources.length || !settings"
        :aria-label="t('recommendations.browse.sourcesLabel')"
        :class="cn(barButton, filtered && barButtonOn, 'max-md:hidden')"
      >
        <span class="max-[699px]:hidden">{{ t('recommendations.browse.sourcesLabel') }}</span>
        <span v-if="sources.length" class="tabular-nums" :class="filtered ? 'text-primary' : 'text-muted-foreground'">
          {{ t('recommendations.feed.sourcesCount', { on: formatNumber(onCount), total: formatNumber(sources.length) }) }}
        </span>
        <ChevronDown :size="13" class="-ms-0.5" :class="filtered ? 'text-primary' : 'text-muted-foreground'" aria-hidden="true" />
      </button>
    </template>
    <div
      class="flex max-h-[min(70vh,32rem)] flex-col gap-px overflow-y-auto max-sm:px-3 max-sm:pt-1"
      data-discover-sources
      role="group"
      :aria-label="t('recommendations.browse.sourcesLabel')"
    >
      <template v-for="source in sources" :key="source">
        <button v-if="source !== 'awards'" type="button" role="switch" :aria-checked="sourceOn(source)" :class="row" @click="handleSource(source)">
          {{ t(`recommendations.browse.sources.${source}`) }}
          <Check v-if="sourceOn(source)" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
        </button>
        <div v-else role="group" :aria-label="t('recommendations.browse.sources.awards')" class="flex flex-col gap-px">
          <span class="px-2 pt-2 pb-0.5 text-xs font-semibold text-muted-foreground">{{ t('recommendations.browse.sources.awards') }}</span>
          <button
            v-for="award in awards"
            :key="award"
            type="button"
            role="switch"
            :aria-checked="awardEnabled(award)"
            :class="cn(row, 'ps-4')"
            @click="handleAward(award)"
          >
            {{ t(`recommendations.browse.awards.${award}`) }}
            <Check v-if="awardEnabled(award)" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
          </button>
        </div>
      </template>
    </div>
  </BrowsePanel>
</template>
