<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { BookOpen, Headphones, Library } from '@lucide/vue'
import type { DashboardShelfCovers } from '@bookorbit/types'

/** Which cover shelves show for a book with both an ebook and an audiobook. */
const covers = defineModel<DashboardShelfCovers>({ required: true })

const { t } = useI18n()

const CHOICES = [
  { value: 'library', icon: Library },
  { value: 'audiobook', icon: Headphones },
  { value: 'ebook', icon: BookOpen },
] as const

function choose(value: DashboardShelfCovers) {
  covers.value = value
}
</script>

<template>
  <fieldset>
    <legend class="text-sm font-semibold text-foreground">{{ t('dashboard.settings.shelfCovers.title') }}</legend>
    <p class="mt-1 text-[13px] text-muted-foreground">{{ t('dashboard.settings.shelfCovers.description') }}</p>
    <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
      <button
        v-for="choice in CHOICES"
        :key="choice.value"
        type="button"
        class="flex min-w-0 flex-col items-start gap-2 rounded-xl border p-3 text-start text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="covers === choice.value ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50'"
        :aria-pressed="covers === choice.value"
        @click="choose(choice.value)"
      >
        <component :is="choice.icon" :size="18" :class="{ 'text-primary': covers === choice.value }" aria-hidden="true" />
        <span class="max-w-full min-w-0 break-words">
          <span class="block text-sm font-medium">{{ t(`dashboard.settings.shelfCovers.${choice.value}`) }}</span>
          <span class="mt-0.5 block text-xs text-muted-foreground">{{ t(`dashboard.settings.shelfCovers.${choice.value}Description`) }}</span>
        </span>
      </button>
    </div>
  </fieldset>
</template>
