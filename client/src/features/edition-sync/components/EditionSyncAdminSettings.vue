<script setup lang="ts">
// When the server indexes. The settings page holds the draft and saves it.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EditionSyncAdminSettings, EditionSyncFilesChangedMode } from '@bookorbit/types'
import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import EditionSyncScheduleField from './EditionSyncScheduleField.vue'

const TEXT = 'editionSync.admin.filesChanged.'
const draft = defineModel<Omit<EditionSyncAdminSettings, 'updatedAt'>>({ required: true })
const emit = defineEmits<{ 'update:valid': [value: boolean] }>()
const { t } = useI18n()

const filesChangedModes = computed(() =>
  (['next_run', 'immediate'] satisfies EditionSyncFilesChangedMode[]).map((value) => ({
    key: value,
    value,
    label: t(`${TEXT}options.${value}`),
    hint: t(`${TEXT}hints.${value}`),
  })),
)

function handleValid(valid: boolean): void {
  emit('update:valid', valid)
}
</script>

<template>
  <div>
    <EditionSyncScheduleField v-model:cron-expression="draft.cronExpression" v-model:run-hours="draft.runHours" @update:valid="handleValid" />
    <section aria-labelledby="edition-sync-files-title">
      <SettingsStrip title-id="edition-sync-files-title" :title="t(`${TEXT}title`)" />
      <SettingsChoices v-model="draft.onFilesChanged" name="edition-sync-files" labelledby="edition-sync-files-title" :options="filesChangedModes" />
    </section>
  </div>
</template>
