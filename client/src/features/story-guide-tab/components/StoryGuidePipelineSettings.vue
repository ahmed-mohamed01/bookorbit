<script setup lang="ts">
import { Loader2 } from '@lucide/vue'
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useStoryGuideSettings } from '../composables/useStoryGuideSettings'

const { t } = useI18n()
const { settings, loading, saving, error, load, save } = useStoryGuideSettings()
const keys = 'book.detail.storyGuideTab.settings'

onMounted(load)

function handlePipeline(plus: boolean): void {
  if (settings.value) void save({ pipeline: plus ? 'plus' : 'upstream', cards: settings.value.cards })
}

function handleCards(cards: boolean): void {
  if (settings.value?.pipeline === 'plus') void save({ pipeline: settings.value.pipeline, cards })
}
</script>

<template>
  <section class="space-y-3" aria-labelledby="story-guide-settings-heading">
    <h3 id="story-guide-settings-heading" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      {{ t(`${keys}.heading`) }}
    </h3>
    <div v-if="loading" class="flex justify-center py-4">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>
    <div v-else-if="settings" class="divide-y divide-border rounded-lg border border-border bg-card shadow-xs">
      <div class="flex items-center justify-between gap-4 px-4 py-3.5">
        <div>
          <p id="story-guide-plus-setting" class="text-sm">{{ t(`${keys}.plus`) }}</p>
          <p id="story-guide-pipeline-help" class="mt-0.5 text-xs text-muted-foreground">{{ t(`${keys}.help`) }}</p>
        </div>
        <ToggleSwitch
          :model-value="settings.pipeline === 'plus'"
          :disabled="saving"
          aria-labelledby="story-guide-plus-setting"
          aria-describedby="story-guide-pipeline-help"
          @update:model-value="handlePipeline"
        />
      </div>
      <div class="flex items-center justify-between gap-4 px-4 py-3.5">
        <p id="story-guide-cards-setting" class="text-sm">{{ t(`${keys}.cards`) }}</p>
        <ToggleSwitch
          :model-value="settings.cards"
          :disabled="saving || settings.pipeline === 'upstream'"
          aria-labelledby="story-guide-cards-setting"
          @update:model-value="handleCards"
        />
      </div>
    </div>
    <p v-if="error" class="text-sm text-destructive" role="alert">{{ t(`${keys}.${error === 'save' ? 'saveError' : 'loadError'}`) }}</p>
  </section>
</template>
