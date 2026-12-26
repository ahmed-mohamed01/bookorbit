<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'
import type { DiscoverAwardId, DiscoverBrowseSettings, DiscoverBrowseSource } from '@bookorbit/types'
import { segmentItem, segmentTrack } from '@/components/browse-header/browse-header'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const props = defineProps<{
  sources: readonly DiscoverBrowseSource[]
  awards: readonly DiscoverAwardId[]
  settings: DiscoverBrowseSettings | null
}>()

const emit = defineEmits<{ toggleSource: [source: DiscoverBrowseSource]; toggleAward: [award: DiscoverAwardId] }>()
const { t } = useI18n()
const awardsOn = computed(() => props.awards.some(awardEnabled))

function awardEnabled(award: DiscoverAwardId) {
  return !props.settings?.sourcesOff.includes('awards') && !props.settings?.awardsOff.includes(award)
}

function handleSource(source: DiscoverBrowseSource) {
  emit('toggleSource', source)
}

function handleAward(award: DiscoverAwardId) {
  emit('toggleAward', award)
}
</script>

<template>
  <div
    :class="[segmentTrack, 'h-auto max-w-full flex-wrap md:flex-nowrap']"
    data-discover-sources
    role="group"
    :aria-label="t('recommendations.browse.sourcesLabel')"
  >
    <template v-for="source in sources" :key="source">
      <Popover v-if="source === 'awards'">
        <PopoverTrigger as-child>
          <!-- A popover trigger, not a toggle: the trigger adds aria-haspopup and aria-expanded, and the name carries on or off. -->
          <button
            type="button"
            :class="cn(segmentItem, 'px-1.5', awardsOn && 'bg-surface-4 font-semibold')"
            :aria-label="
              t(awardsOn ? 'recommendations.browse.sourceOn' : 'recommendations.browse.sourceOff', {
                name: t('recommendations.browse.sources.awards'),
              })
            "
          >
            {{ t('recommendations.browse.sources.awards') }}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" class="max-h-[60vh] w-56 overflow-y-auto p-1.5">
          <button
            v-for="award in awards"
            :key="award"
            type="button"
            role="switch"
            :aria-checked="awardEnabled(award)"
            class="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-2 text-start text-sm hover:bg-muted"
            @click="handleAward(award)"
          >
            {{ t(`recommendations.browse.awards.${award}`) }}
            <Check v-if="awardEnabled(award)" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
          </button>
        </PopoverContent>
      </Popover>
      <button
        v-else
        type="button"
        :class="cn(segmentItem, 'px-1.5')"
        :aria-pressed="!settings?.sourcesOff.includes(source)"
        @click="handleSource(source)"
      >
        {{ t(`recommendations.browse.sources.${source}`) }}
      </button>
    </template>
  </div>
</template>
