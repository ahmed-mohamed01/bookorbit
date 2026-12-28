<script setup lang="ts">
// What travels between the two servers. Three come from Audiobookshelf, the last goes back to it.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookCheck, ChartNoAxesColumn, Headphones, Send } from '@lucide/vue'

import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import SettingsToggleItem from '@/features/settings/fork/SettingsToggleItem.vue'
import type { AudiobookshelfDraft } from '../composables/useAudiobookshelfDraft'

const TEXT = 'settings.integrations.audiobookshelf.data.'
const ITEMS = [
  { key: 'syncStatus', icon: BookCheck },
  { key: 'syncPosition', icon: Headphones },
  { key: 'syncSessions', icon: ChartNoAxesColumn },
  { key: 'pushPosition', icon: Send },
] as const

const draft = defineModel<AudiobookshelfDraft>({ required: true })
const { t } = useI18n()
const on = computed(() => ITEMS.filter(({ key }) => draft.value[key]).length)
</script>

<template>
  <section aria-labelledby="audiobookshelf-data-title">
    <SettingsStrip title-id="audiobookshelf-data-title" :title="t(`${TEXT}title`)">
      <p class="shrink-0 text-xs text-muted-foreground tabular-nums">{{ t(`${TEXT}onCount`, { on, total: ITEMS.length }) }}</p>
    </SettingsStrip>
    <div class="grid gap-px bg-border @min-[40rem]:grid-cols-2">
      <SettingsToggleItem
        v-for="item in ITEMS"
        :id="`audiobookshelf-${item.key}`"
        :key="item.key"
        v-model="draft[item.key]"
        :icon="item.icon"
        :label="t(`${TEXT}${item.key}.label`)"
        :hint="t(`${TEXT}${item.key}.description`)"
      />
    </div>
  </section>
</template>
