<script setup lang="ts">
// Fork: one setting with its control at the end, or below on a narrow card.
defineProps<{ label: string; hint?: string; /** The field the label names, when there is one. */ controlId?: string; error?: string | null }>()
</script>

<template>
  <div
    class="flex flex-col gap-2.5 px-4 py-3.5 md:px-6 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:justify-between @min-[36rem]:gap-6"
  >
    <div class="min-w-0">
      <component :is="controlId ? 'label' : 'p'" :for="controlId" class="settings-label block">{{ label }}</component>
      <p v-if="error" :id="controlId && `${controlId}-hint`" class="settings-prose mt-0.5 text-xs text-destructive" role="alert">{{ error }}</p>
      <p v-else-if="hint" :id="controlId && `${controlId}-hint`" class="settings-hint settings-prose">{{ hint }}</p>
    </div>
    <div class="flex min-w-0 shrink-0 flex-col gap-2 @min-[36rem]:items-end"><slot /></div>
  </div>
</template>
