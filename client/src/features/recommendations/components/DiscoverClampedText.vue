<script setup lang="ts">
import { useExpandable } from '../composables/useExpandable'
import DiscoverMoreButton from './DiscoverMoreButton.vue'

// Someone's words cut to a few lines, with a foot that holds what is known about them and, only when they run over, More.
defineProps<{ text: string; lines: 3 | 5; of: string }>()
const { open, cut, toggle } = useExpandable()
const CLAMPS = { 3: 'line-clamp-3', 5: 'line-clamp-5' } as const
</script>

<template>
  <div ref="card" class="space-y-1">
    <p data-clamp class="text-sm leading-normal wrap-anywhere whitespace-pre-line" :class="open ? '' : CLAMPS[lines]" v-text="text" />
    <div v-if="$slots.default || cut" class="flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground">
      <span class="min-w-0"><slot /></span>
      <DiscoverMoreButton v-if="cut" :open="open" :of="of" @toggle="toggle" />
    </div>
  </div>
</template>
