<script setup lang="ts" generic="T extends string | number">
// Fork: BookOrbit-style segmented control, a rounded rectangle and not pills.
import { computed } from 'vue'
import { moveRadioChoice } from '@/lib/radio-keys'

const props = defineProps<{
  modelValue: T
  options: { value: T; label: string; count?: number }[]
  label: string
  disabled?: boolean
  /** Stretch the segments across the available width. */
  block?: boolean
  /** The taller control of a settings row. */
  large?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: T] }>()

/** The segment Tab lands on: the chosen one, or the first while none is. */
const tabStop = computed(() => (props.options.some((option) => option.value === props.modelValue) ? props.modelValue : props.options[0]?.value))

/** Choosing the chosen one again changes nothing, as with a select. */
function handleSelect(value: T): void {
  if (value !== props.modelValue) emit('update:modelValue', value)
}

/** The segments sit side by side, so up and down stay with the page: Convert to M4B walks its books with them. */
function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') moveRadioChoice(event)
}
</script>

<template>
  <div
    role="radiogroup"
    :aria-label="label"
    class="min-w-0 max-w-full gap-0.5 rounded-md border border-input bg-muted p-0.5"
    :class="[block ? 'flex' : 'inline-flex', disabled ? 'opacity-50' : '']"
    @keydown="handleKeydown"
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="modelValue === option.value"
      :tabindex="tabStop === option.value ? 0 : -1"
      :disabled="disabled"
      class="inline-flex min-w-0 items-center justify-center gap-1 rounded-xs whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed"
      :class="[
        large ? 'h-8 grow px-1.5 text-[13px] @min-[36rem]:min-w-9 @min-[36rem]:px-2.5 md:h-7' : 'h-6 px-2 text-xs',
        block ? 'grow basis-0' : '',
        modelValue === option.value
          ? 'bg-background font-semibold text-foreground shadow-xs'
          : 'font-medium text-muted-foreground hover:text-foreground',
      ]"
      @click="handleSelect(option.value)"
    >
      <span class="truncate">{{ option.label }}</span>
      <span v-if="option.count !== undefined" class="tabular-nums" :class="modelValue === option.value ? 'text-foreground' : 'text-muted-foreground'">
        {{ option.count }}
      </span>
    </button>
  </div>
</template>
