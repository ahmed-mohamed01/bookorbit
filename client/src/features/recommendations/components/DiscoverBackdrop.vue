<script setup lang="ts">
import { computed } from 'vue'
import { httpsCoverUrl } from '../lib/discover-books'

const props = defineProps<{ coverUrl: string | null | undefined }>()
const src = computed(() => httpsCoverUrl(props.coverUrl ?? null, true))
</script>

<template>
  <!-- A cover blurred behind a dark veil: white text stays readable over any art. -->
  <div class="relative isolate overflow-hidden rounded-lg bg-scrim-media text-cover-chip-foreground">
    <img
      v-if="src"
      :key="src"
      :src="src"
      alt=""
      aria-hidden="true"
      decoding="async"
      referrerpolicy="no-referrer"
      data-discover-backdrop
      class="pointer-events-none absolute -inset-10 -z-10 size-[calc(100%+5rem)] max-w-none scale-110 object-cover blur-2xl"
    />
    <span aria-hidden="true" class="pointer-events-none absolute inset-0 -z-10 bg-cover-chip" />
    <slot />
  </div>
</template>
