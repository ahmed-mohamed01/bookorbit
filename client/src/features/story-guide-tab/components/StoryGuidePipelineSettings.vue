<script setup lang="ts">
// Fork: Settings › Fork settings › Story guide. Admin only.
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { IdCard, Info } from '@lucide/vue'
import type { ForkStoryGuideSettings } from '@bookorbit/types'
import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import SettingsToggleItem from '@/features/settings/fork/SettingsToggleItem.vue'
import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { useStoryGuideSettings } from '../composables/useStoryGuideSettings'

const TEXT = 'book.detail.storyGuideTab.settings.'
const PEOPLE = 3
const MOMENTS = 5
/** Widths of the drawn lines of text, in percent. */
const PLUS_LINES = [82, 64]
const STANDARD_LINES = [46, 92, 84, 90, 38]

const { t } = useI18n()
const { settings, saving, error, load, save } = useStoryGuideSettings()
const { draft, unsaved, reset } = useSettingsDraft(() => settings.value)

onMounted(load)

const pipelines = computed(() =>
  (['plus', 'upstream'] satisfies ForkStoryGuideSettings['pipeline'][]).map((value) => ({
    key: value,
    value,
    label: t(`${TEXT}${value}.label`),
    hint: t(`${TEXT}${value}.hint`),
  })),
)

async function handleSave(): Promise<void> {
  if (!draft.value) return
  await save({ ...draft.value })
  if (error.value) toast.error(t(`${TEXT}saveError`))
  else toast.success(t('forkSettings.saved'))
}
</script>

<template>
  <SettingsForm v-if="draft" :unsaved="unsaved" :name="t('forkSettings.storyGuide.title')" :saving="saving" @save="handleSave" @discard="reset">
    <section aria-labelledby="story-guide-pipeline-title">
      <SettingsStrip title-id="story-guide-pipeline-title" :title="t(`${TEXT}heading`)" />
      <SettingsChoices v-model="draft.pipeline" name="story-guide" labelledby="story-guide-pipeline-title" :options="pipelines" tall>
        <template #art="{ value, selected }">
          <span class="flex w-full max-w-80 flex-col justify-center gap-3" :class="selected ? 'text-primary' : 'text-muted-foreground'">
            <template v-if="value === 'plus'">
              <span class="flex gap-2">
                <span v-for="person in PEOPLE" :key="person" class="h-11 w-15 rounded-[5px] bg-current opacity-50" />
              </span>
              <span class="relative flex max-w-52 items-center justify-between">
                <span class="absolute inset-x-0 h-px bg-current opacity-50" />
                <span v-for="moment in MOMENTS" :key="moment" class="relative size-2.5 rounded-full bg-current" />
              </span>
            </template>
            <span
              v-for="(width, line) in value === 'plus' ? PLUS_LINES : STANDARD_LINES"
              :key="line"
              class="h-1.5 rounded-[3px] bg-current opacity-50"
              :style="{ width: `${width}%` }"
            />
          </span>
        </template>
      </SettingsChoices>
    </section>

    <section aria-labelledby="story-guide-plus-title">
      <SettingsStrip title-id="story-guide-plus-title" :title="t(`${TEXT}inPlus`)" />
      <SettingsToggleItem
        v-if="draft.pipeline === 'plus'"
        id="story-guide-cards"
        v-model="draft.cards"
        :icon="IdCard"
        :label="t(`${TEXT}cards.label`)"
        :hint="t(`${TEXT}cards.hint`)"
      />
      <p v-else class="px-4 py-4 text-xs text-muted-foreground md:px-6">{{ t(`${TEXT}needsPlus`) }}</p>
    </section>

    <p class="flex items-start gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground md:px-6">
      <Info class="mt-px size-3.5 shrink-0" aria-hidden="true" />
      {{ t(`${TEXT}help`) }}
    </p>
  </SettingsForm>
  <SettingsLoadState v-else :error="error ? t(`${TEXT}loadError`) : null" @retry="load" />
</template>
