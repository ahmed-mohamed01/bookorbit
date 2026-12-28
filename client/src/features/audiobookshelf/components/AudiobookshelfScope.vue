<script setup lang="ts">
// Which books sync on their own, picked from two small drawings of a shelf.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'

import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const TEXT = 'settings.integrations.audiobookshelf.scope.'
const BOOKS = 14
const PICKED = [2, 5]
const all = defineModel<boolean>({ required: true })
const { t } = useI18n()

const choices = computed(() => [
  { key: 'all', value: true, label: t(`${TEXT}all`), hint: t(`${TEXT}allHint`) },
  { key: 'chosen', value: false, label: t(`${TEXT}chosen`), hint: t(`${TEXT}chosenHint`) },
])

function syncs(everything: boolean, book: number): boolean {
  return everything || PICKED.includes(book)
}

function bookClass(everything: boolean, selected: boolean, book: number): string {
  if (!syncs(everything, book)) return 'border border-dashed border-border bg-foreground/4'
  if (!selected) return 'bg-foreground/20'
  return book % 3 === 1 ? 'bg-primary/60' : 'bg-primary/40'
}
</script>

<template>
  <section aria-labelledby="audiobookshelf-scope-title">
    <SettingsStrip title-id="audiobookshelf-scope-title" :title="t(`${TEXT}title`)" />
    <SettingsChoices v-model="all" name="audiobookshelf-scope" labelledby="audiobookshelf-scope-title" :options="choices">
      <template #art="{ value, selected }">
        <span
          v-for="book in BOOKS"
          :key="book"
          class="relative size-14 shrink-0 rounded-[4px] transition-colors"
          :class="bookClass(value, selected, book)"
        >
          <span
            v-if="syncs(value, book)"
            class="absolute -end-1 -bottom-1 grid size-4 place-items-center rounded-full border-2 border-background"
            :class="selected ? 'bg-primary text-primary-foreground' : 'bg-muted-foreground text-background'"
          >
            <Check :size="8" :stroke-width="4" />
          </span>
        </span>
      </template>
    </SettingsChoices>
  </section>
</template>
