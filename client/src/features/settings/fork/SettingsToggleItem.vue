<script setup lang="ts">
// Fork: one switch with an icon that lights up with it, for a grid of switches in a settings card.
import type { Component } from 'vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'

defineProps<{ id: string; icon: Component; label: string; hint: string; disabled?: boolean }>()

const on = defineModel<boolean>({ required: true })
</script>

<template>
  <div class="flex min-w-0 items-start gap-3 bg-card px-4 py-4 md:px-6">
    <span
      class="grid size-8.5 shrink-0 place-items-center rounded-lg transition-colors"
      :class="on ? 'bg-primary/15 text-primary' : 'bg-foreground/6 text-muted-foreground ring-1 ring-border'"
      aria-hidden="true"
    >
      <component :is="icon" :size="17" />
    </span>
    <div class="min-w-0 flex-1">
      <label :for="id" class="cursor-pointer text-sm font-semibold text-foreground">{{ label }}</label>
      <p :id="`${id}-hint`" class="settings-hint settings-prose">{{ hint }}</p>
    </div>
    <ToggleSwitch :id="id" v-model="on" class="mt-0.5" :disabled="disabled" :aria-describedby="`${id}-hint`" />
  </div>
</template>
