<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverScoreBreakdown } from '@bookorbit/types'

const props = defineProps<{ score: DiscoverScoreBreakdown }>()
const { t } = useI18n()

const ORDER = ['readers', 'taste', 'reception', 'critics', 'awards', 'lane'] as const

const rows = computed(() =>
  ORDER.filter((key) => props.score[key].max !== 0).map((key) => {
    const { points, max } = props.score[key]
    const label = t(`recommendations.picks.score.${key}`)
    return {
      key,
      label,
      points: Math.round(points),
      max,
      width: `${max > 0 ? Math.min(100, (points / max) * 100) : 0}%`,
      aria: t('recommendations.picks.score.part', { label, points: Math.round(points), max }),
    }
  }),
)
const total = computed(() => Math.round(ORDER.reduce((sum, key) => sum + props.score[key].points, 0)))
</script>

<template>
  <details class="group mt-5">
    <summary
      class="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 rounded-md text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
    >
      <span>{{ t('recommendations.picks.score.title') }}</span>
      <span class="text-[13px] font-normal text-muted-foreground">{{ t('recommendations.picks.score.total', { points: total }) }}</span>
    </summary>
    <ul class="mt-1 space-y-1.5">
      <li v-for="row in rows" :key="row.key" :aria-label="row.aria">
        <div class="flex items-baseline justify-between gap-2 text-[13px]" aria-hidden="true">
          <span class="text-muted-foreground">{{ row.label }}</span>
          <span class="tabular-nums">{{ row.points }}/{{ row.max }}</span>
        </div>
        <div class="mt-0.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div class="h-full rounded-full bg-primary" :style="{ width: row.width }" />
        </div>
      </li>
    </ul>
  </details>
</template>
