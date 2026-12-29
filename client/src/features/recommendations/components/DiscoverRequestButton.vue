<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Clock, Loader2, WandSparkles } from '@lucide/vue'

defineProps<{ label?: string; accessibleName?: string; disabled?: boolean; submitting?: boolean; requested?: boolean }>()
const emit = defineEmits<{ request: [] }>()
const { t } = useI18n()

const shimmerClass =
  "h-8 gap-1.5 border border-primary/45 bg-linear-to-br from-primary/12 to-card px-2 text-xs font-medium text-foreground shadow-[0_0_12px_color-mix(in_oklch,var(--primary)_22%,transparent)] transition-shadow disabled:shadow-none after:pointer-events-none after:absolute after:-inset-y-2 after:-start-[70%] after:z-0 after:w-2/5 after:rotate-24 after:bg-linear-to-r after:from-transparent after:via-primary/22 after:to-transparent after:content-[''] motion-safe:enabled:hover:after:animate-[request-shimmer_700ms_ease-out] motion-safe:enabled:focus-visible:after:animate-[request-shimmer_700ms_ease-out] disabled:after:hidden motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11"

function handleRequest() {
  emit('request')
}
</script>

<template>
  <button
    v-if="requested"
    type="button"
    disabled
    :aria-label="accessibleName"
    class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-warning/35 bg-warning/8 px-2 text-xs font-medium whitespace-nowrap text-foreground [@media(pointer:coarse)]:min-h-11"
  >
    <Clock :size="15" class="text-warning" aria-hidden="true" />
    {{ t('recommendations.requested') }}
  </button>
  <button
    v-else
    type="button"
    :class="shimmerClass"
    class="group/request relative isolate inline-flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-none disabled:opacity-60"
    :disabled="disabled || submitting"
    :aria-label="accessibleName"
    @click="handleRequest"
  >
    <Loader2 v-if="submitting" :size="15" class="relative z-10 motion-safe:animate-spin" aria-hidden="true" />
    <WandSparkles
      v-else
      :size="15"
      class="relative z-10 text-primary motion-safe:group-hover/request:animate-[request-wand_650ms_ease-in-out] motion-safe:group-focus-visible/request:animate-[request-wand_650ms_ease-in-out]"
      aria-hidden="true"
    />
    <span class="relative z-10">{{ label ?? t('bookRequests.search.request') }}</span>
  </button>
</template>
