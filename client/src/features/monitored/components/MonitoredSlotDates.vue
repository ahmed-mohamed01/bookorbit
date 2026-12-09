<script setup lang="ts">
import { computed } from 'vue'
import { BellDot, TriangleAlert } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { MonitoredFormat, MonitoredFormatRelease } from '@bookorbit/types'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { MonitoredReleaseRow } from '../composables/useReleaseRows'
import { useReleasePatternCopy } from '../composables/useReleasePatternCopy'
import MonitoredReleaseDatePopover from './MonitoredReleaseDatePopover.vue'
import MonitoredReleasePatternMarker from './MonitoredReleasePatternMarker.vue'

/** The release date of a format card's stat line, with the alerts that sit next to it. */
const props = defineProps<{
  format: MonitoredFormat
  row: MonitoredReleaseRow
  /** The probe's view of this format, which carries the release pattern guess. */
  release?: MonitoredFormatRelease | null
  owned?: boolean
  /** The other format's listed date, which the pattern wording measures its gap from. */
  otherDate?: string | null
  label: string
  open: boolean
  /** May look release dates up and change them. */
  canManage: boolean
  refreshing: boolean
}>()
const emit = defineEmits<{
  'open-change': [format: MonitoredFormat, open: boolean]
  set: [format: MonitoredFormat, releaseDate: string]
  clear: [format: MonitoredFormat]
  refresh: []
}>()

const { t } = useI18n()
const describePattern = useReleasePatternCopy()
const patternCopy = computed(() =>
  describePattern(props.release, props.format, props.owned ?? false, { otherDate: props.otherDate, editable: props.row.editable }),
)
// The popover header already says when the format was last checked, so only the next check joins the summary.
const patternBasis = computed(() => (patternCopy.value ? [patternCopy.value.summary, patternCopy.value.nextCheck].filter(Boolean).join(' ') : null))
// A viewer who cannot edit gets no popover, so the guess joins the date's own tooltip.
const readOnlyDetails = computed(() => (patternCopy.value ? [...props.row.details, patternCopy.value.summary] : props.row.details))
// The marker's tooltip already says the date is not confirmed, so the warning would repeat it.
const showUnconfirmed = computed(() => props.row.unconfirmed && !patternCopy.value)

function handleOpenChange(format: MonitoredFormat, open: boolean) {
  emit('open-change', format, open)
}

function handleSet(format: MonitoredFormat, releaseDate: string) {
  emit('set', format, releaseDate)
}

function handleClear(format: MonitoredFormat) {
  emit('clear', format)
}

function handleRefresh() {
  emit('refresh')
}

function handlePatternOpen(format: MonitoredFormat) {
  emit('open-change', format, true)
}
</script>

<template>
  <MonitoredReleaseDatePopover
    v-if="row.editable"
    :format="format"
    :open="open"
    :label="label"
    :muted="row.muted"
    :current-date="row.date"
    :source="row.source"
    :details="row.details"
    :basis="patternBasis"
    :suggestion="row.suggestion"
    :state="row.dates"
    :can-refresh="canManage"
    :refreshing="refreshing"
    @open-change="handleOpenChange"
    @set="handleSet"
    @clear="handleClear"
    @refresh="handleRefresh"
  />
  <TooltipProvider v-else>
    <Tooltip>
      <TooltipTrigger as-child>
        <span
          tabindex="0"
          class="inline-flex items-center rounded-xs text-[14px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          :class="row.muted ? 'text-muted-foreground' : 'text-foreground'"
          >{{ label }}</span
        >
      </TooltipTrigger>
      <TooltipContent v-if="readOnlyDetails.length" class="max-w-64" data-testid="release-date-tooltip">
        <span v-for="line in readOnlyDetails" :key="line" class="block">{{ line }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>

  <MonitoredReleasePatternMarker
    :format="format"
    :release="release"
    :owned="owned ?? false"
    :other-date="otherDate"
    :interactive="row.editable"
    @open="handlePatternOpen"
  />
  <TooltipProvider v-if="row.suggestion && row.editable">
    <Tooltip>
      <TooltipTrigger as-child>
        <span
          tabindex="0"
          data-testid="release-date-suggestion"
          class="inline-flex items-center rounded-sm text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <BellDot :size="14" aria-hidden="true" />
          <span class="sr-only">{{ t('monitored.panel.releaseDates.suggestedLabel') }}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent class="max-w-64">
        <span class="block">{{ row.suggestion.text }}</span>
        <span class="block">{{ row.suggestionHint }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
  <TooltipProvider v-if="showUnconfirmed">
    <Tooltip>
      <TooltipTrigger as-child>
        <span tabindex="0" data-testid="release-date-unconfirmed" class="inline-flex items-center rounded-sm text-[var(--pill-warning)]">
          <TriangleAlert :size="14" aria-hidden="true" />
          <span class="sr-only">{{ t('monitored.panel.releaseDates.notConfirmed') }}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent class="max-w-64">{{ row.unconfirmedHint }}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
