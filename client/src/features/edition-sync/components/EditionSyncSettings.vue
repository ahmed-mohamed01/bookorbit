<script setup lang="ts">
// Which of the reader's own books stay in step. The settings page holds the draft and saves it.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Headphones } from '@lucide/vue'
import type { EditionSyncBookSyncMode, UpsertEditionSyncSettingsPayload } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const TEXT = 'editionSync.user.'
const PAIRS = 8
const PICKED = 2
const MODES: { value: EditionSyncBookSyncMode; key: string }[] = [
  { value: 'all_eligible', key: 'allEligible' },
  { value: 'selected_only', key: 'selectedOnly' },
]

const draft = defineModel<Required<UpsertEditionSyncSettingsPayload>>({ required: true })
const { t } = useI18n()

const modes = computed(() =>
  MODES.map(({ value, key }) => ({ key, value, label: t(`${TEXT}scope.${key}.label`), hint: t(`${TEXT}scope.${key}.description`) })),
)

function pairClass(mode: EditionSyncBookSyncMode, selected: boolean, pair: number): string {
  if (mode === 'selected_only' && pair !== PICKED) return 'border-dashed border-border text-muted-foreground'
  return selected ? 'border-primary bg-primary/15 text-primary' : 'border-muted-foreground/50 bg-foreground/10 text-foreground'
}
</script>

<template>
  <section aria-labelledby="edition-sync-mine-title">
    <SettingsStrip title-id="edition-sync-mine-title" :title="t(`${TEXT}title`)">
      <ToggleSwitch v-model="draft.enabled" :aria-label="t(`${TEXT}enable.title`)" data-testid="edition-sync-mine" />
    </SettingsStrip>
    <SettingsChoices
      v-model="draft.bookSyncMode"
      name="edition-sync-scope"
      labelledby="edition-sync-mine-title"
      :options="modes"
      :disabled="!draft.enabled"
    >
      <template #art="{ value, selected }">
        <span
          v-for="pair in PAIRS"
          :key="pair"
          class="flex h-13 w-17 shrink-0 items-center justify-center gap-2 rounded-[4px] border transition-colors"
          :class="pairClass(value, selected, pair)"
        >
          <BookOpen :size="15" />
          <Headphones :size="15" />
        </span>
      </template>
    </SettingsChoices>
  </section>
</template>
