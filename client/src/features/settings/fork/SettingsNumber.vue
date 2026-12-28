<script setup lang="ts">
// Fork: a whole number with its unit. An empty field is NaN, so the page can refuse to save it.
defineProps<{ id: string; min: number; max: number; unit?: string; invalid?: boolean; disabled?: boolean; label?: string; describedby?: string }>()

const value = defineModel<number>({ required: true })

function handleInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  value.value = raw.trim() === '' ? Number.NaN : Number(raw)
}
</script>

<template>
  <div class="flex items-center gap-2 text-sm text-muted-foreground">
    <input
      :id="id"
      type="number"
      inputmode="numeric"
      step="1"
      class="settings-control w-20 tabular-nums"
      :min="min"
      :max="max"
      :value="Number.isNaN(value) ? '' : value"
      :disabled="disabled"
      :aria-label="label"
      :aria-describedby="describedby ?? (label ? undefined : `${id}-hint`)"
      :aria-invalid="invalid ? 'true' : undefined"
      @input="handleInput"
    />
    <span v-if="unit">{{ unit }}</span>
  </div>
</template>
