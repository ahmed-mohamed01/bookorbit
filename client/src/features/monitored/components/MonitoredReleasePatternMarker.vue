<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarClock, Headphones, Hourglass } from '@lucide/vue'
import type { MonitoredFormat, MonitoredFormatRelease } from '@bookorbit/types'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useReleasePatternCopy } from '../composables/useReleasePatternCopy'
import type { ReleasePatternIcon } from '../lib/release-pattern-copy'

/**
 * A guess about a format nothing lists yet, read from how its work, series or author releases. It is
 * never a release date, so it opens the release date popover where the owner can check or set one.
 */
const props = defineProps<{
  format: MonitoredFormat
  release: MonitoredFormatRelease | null | undefined
  owned: boolean
  /** The other format's listed date, so a history guess can say how far behind it usually comes. */
  otherDate?: string | null
  /** Opens the release date popover; off for viewers who cannot look dates up. */
  interactive: boolean
}>()
const emit = defineEmits<{ open: [format: MonitoredFormat] }>()

const { t } = useI18n()
const describe = useReleasePatternCopy()

const ICONS: Record<ReleasePatternIcon, typeof CalendarClock> = {
  calendar: CalendarClock,
  hourglass: Hourglass,
  headphones: Headphones,
}

const copy = computed(() => describe(props.release, props.format, props.owned, { otherDate: props.otherDate, editable: props.interactive }))
const icon = computed(() => (copy.value ? ICONS[copy.value.icon] : null))
const label = computed(() => t('monitored.slot.pattern.label', { format: t(`monitored.formats.${props.format}`) }))

function handleClick() {
  emit('open', props.format)
}
</script>

<template>
  <TooltipProvider v-if="copy && icon">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          v-if="interactive"
          type="button"
          data-testid="release-pattern-marker"
          :data-icon="copy.icon"
          class="inline-flex items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [@media(pointer:coarse)]:p-1"
          :aria-label="label"
          @click="handleClick"
        >
          <component :is="icon" :size="14" aria-hidden="true" />
        </button>
        <span
          v-else
          tabindex="0"
          data-testid="release-pattern-marker"
          :data-icon="copy.icon"
          class="inline-flex items-center rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <component :is="icon" :size="14" aria-hidden="true" />
          <span class="sr-only">{{ label }}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent class="max-w-64" data-testid="release-pattern-tooltip">
        <span class="block">{{ copy.summary }}</span>
        <span v-if="copy.checked" class="block">{{ copy.checked }}</span>
        <span v-if="copy.nextCheck" class="block" data-testid="release-pattern-next-check">{{ copy.nextCheck }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
