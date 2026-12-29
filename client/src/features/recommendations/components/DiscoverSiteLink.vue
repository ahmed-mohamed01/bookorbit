<script setup lang="ts">
import { ExternalLink } from '@lucide/vue'

defineProps<{ href: string }>()
</script>

<template>
  <a
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    class="-my-3 inline-flex min-h-11 items-center gap-1.5 rounded-sm text-[13px] font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
  >
    <slot />
    <ExternalLink :size="14" class="shrink-0" aria-hidden="true" />
  </a>
</template>
