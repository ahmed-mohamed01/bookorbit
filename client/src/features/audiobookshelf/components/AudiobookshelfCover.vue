<script setup lang="ts">
import { ref, watch } from 'vue'
import { Headphones } from '@lucide/vue'

const props = defineProps<{ src: string }>()
const failed = ref(false)

watch(
  () => props.src,
  () => {
    failed.value = false
  },
)

function handleError(): void {
  failed.value = true
}
</script>

<template>
  <span class="grid size-12 shrink-0 place-items-center overflow-hidden rounded-[4px] bg-muted text-muted-foreground">
    <img v-if="!failed" :src="src" alt="" loading="lazy" class="size-full object-cover" @error="handleError" />
    <Headphones v-else :size="18" aria-hidden="true" />
  </span>
</template>
