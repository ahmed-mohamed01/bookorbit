<script setup lang="ts" generic="T extends string | boolean">
// Fork: one choice out of two or three, each drawn as a card. With an `art` slot the card shows a
// small picture of what it does; without one it is a plain bordered card.
import { moveRadioChoice } from '@/lib/radio-keys'

defineProps<{
  /** Prefix of the card ids, which must be unique on the page. */
  name: string
  labelledby: string
  options: { key: string; value: T; label: string; hint: string }[]
  disabled?: boolean
  /** A taller picture. */
  tall?: boolean
}>()

const model = defineModel<T>({ required: true })

function choose(value: T): void {
  model.value = value
}
</script>

<template>
  <div
    role="radiogroup"
    :aria-labelledby="labelledby"
    class="grid gap-3 px-4 pt-4 pb-5 transition-opacity md:px-6"
    :class="[
      options.length === 3 ? '@min-[40rem]:grid-cols-3' : '@min-[36rem]:grid-cols-2',
      $slots.art ? 'gap-4 @min-[48rem]:gap-6' : '',
      disabled ? 'opacity-50' : '',
    ]"
    @keydown="moveRadioChoice"
  >
    <button
      v-for="option in options"
      :id="`${name}-${option.key}`"
      :key="option.key"
      type="button"
      role="radio"
      class="group flex min-w-0 flex-col rounded-md text-start focus:outline-none disabled:cursor-not-allowed"
      :class="
        $slots.art
          ? 'gap-2.5'
          : [
              'border bg-background px-3.5 py-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring',
              model === option.value ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-muted-foreground',
            ]
      "
      :aria-checked="model === option.value"
      :aria-label="option.label"
      :aria-describedby="`${name}-${option.key}-hint`"
      :tabindex="model === option.value ? 0 : -1"
      :disabled="disabled"
      @click="choose(option.value)"
    >
      <span
        v-if="$slots.art"
        class="relative flex w-full items-center gap-2.5 overflow-hidden rounded-md border border-border bg-background px-4 outline-2 outline-offset-2 transition-[outline-color] group-focus-visible:ring-2 group-focus-visible:ring-ring"
        :class="[
          tall ? 'h-32 @min-[36rem]:h-37' : 'h-24',
          model === option.value ? 'outline-primary' : 'outline-transparent group-hover:outline-border',
        ]"
        aria-hidden="true"
      >
        <slot name="art" :value="option.value" :selected="model === option.value" />
      </span>
      <span class="min-w-0">
        <span class="block text-sm font-medium" :class="model === option.value ? 'text-primary' : 'text-foreground'">{{ option.label }}</span>
        <span :id="`${name}-${option.key}-hint`" class="settings-hint settings-prose block">{{ option.hint }}</span>
      </span>
    </button>
  </div>
</template>
