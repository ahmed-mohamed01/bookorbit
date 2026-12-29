<script setup lang="ts">
// Fork: the heading strip of one settings section, drawn like the groups on Metadata › Providers.
defineProps<{ titleId: string; title: string }>()
</script>

<template>
  <header class="flex min-h-10 items-center justify-between gap-4 border-y border-border bg-muted/50 px-4 py-2 md:px-6">
    <h3 :id="titleId" class="settings-card-title">{{ title }}</h3>
    <slot />
  </header>
</template>
