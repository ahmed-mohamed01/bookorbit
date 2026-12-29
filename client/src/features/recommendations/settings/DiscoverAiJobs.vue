<script setup lang="ts">
// Fork: which AI does each of Discover's jobs: the Fast model from AI settings, or the user's own Ollama.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Cloud, HardDrive } from '@lucide/vue'

import EmailSegmented from '@/features/email/components/EmailSegmented.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import { LOCAL_AI_JOBS, type LocalAiJob, type WebListsSettings } from '../api/web-lists'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { MAX_TIMEOUT, MIN_TIMEOUT } from '../composables/useWebListsSettings'

const props = defineProps<{ timeoutValid: boolean }>()
const emit = defineEmits<{ job: [job: LocalAiJob, local: boolean] }>()
const draft = defineModel<WebListsSettings>({ required: true })
const { t } = useI18n()

const hasOllama = computed(() => Boolean(draft.value.modelUrl))
const options = computed(() => [
  { value: 'fast', label: t('discoverAi.jobs.fast'), icon: Cloud },
  { value: 'ollama', label: t('discoverAi.jobs.ollama'), icon: HardDrive, disabled: !hasOllama.value },
])

/** Without an address the Fast model does every job, whatever was picked before. */
function workerOf(job: LocalAiJob): string {
  return hasOllama.value && draft.value.localJobs.includes(job) ? 'ollama' : 'fast'
}

function setWorker(job: LocalAiJob, worker: string | null): void {
  emit('job', job, worker === 'ollama')
}

function setAddress(event: Event): void {
  draft.value.modelUrl = (event.target as HTMLInputElement).value.trim() || null
}
</script>

<template>
  <section aria-labelledby="discover-jobs-title" data-testid="discover-ai-jobs">
    <SettingsStrip title-id="discover-jobs-title" :title="t('discoverAi.jobs.title')" />
    <div class="grid @min-[48rem]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div class="min-w-0 px-4 pt-4 pb-2 md:px-6">
        <p class="settings-prose text-[13px] text-foreground">
          {{ t('discoverAi.ollama.help') }}
          <RouterLink
            :to="{ name: 'settings-admin-ai' }"
            class="rounded-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >{{ t('discoverAi.ollama.aiSettings') }}</RouterLink
          >
        </p>
        <ul class="mt-1 divide-y divide-border/70">
          <li v-for="job in LOCAL_AI_JOBS" :key="job" class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-3">
            <span class="min-w-0 flex-1 basis-56">
              <span class="settings-label block">{{ t(`discoverAi.jobs.${job}.label`) }}</span>
              <span class="settings-hint settings-prose block">{{ t(`discoverAi.jobs.${job}.help`) }}</span>
            </span>
            <EmailSegmented
              class="!self-center"
              :model-value="workerOf(job)"
              :options="options"
              :label="t(`discoverAi.jobs.${job}.label`)"
              :data-job="job"
              @update:model-value="setWorker(job, $event)"
            />
          </li>
        </ul>
      </div>
      <div class="flex min-w-0 flex-col gap-4 border-t border-border px-4 py-4 md:px-6 md:pb-5 @min-[48rem]:border-s @min-[48rem]:border-t-0">
        <SettingsField
          v-slot="{ describedBy }"
          input-id="discover-ai-ollama"
          :label="t('discoverAi.ollama.address')"
          :brief="t('discoverAi.ollama.addressHelp')"
        >
          <input
            id="discover-ai-ollama"
            type="url"
            class="settings-control"
            placeholder="http://192.168.1.10:11434"
            maxlength="500"
            :value="draft.modelUrl ?? ''"
            :aria-describedby="describedBy"
            @input="setAddress"
          />
        </SettingsField>
        <template v-if="hasOllama">
          <SettingsField input-id="discover-ai-model" :label="t('discoverAi.ollama.model')">
            <input
              id="discover-ai-model"
              v-model.trim="draft.model"
              type="text"
              class="settings-control"
              required
              maxlength="100"
              pattern="[\w.:\/\-]+"
            />
          </SettingsField>
          <SettingsField
            v-slot="{ describedBy, invalid }"
            input-id="discover-ai-timeout"
            :label="t('discoverAi.ollama.timeout')"
            :brief="t('discoverAi.ollama.timeoutHelp')"
            :error="props.timeoutValid ? null : t('discoverAi.ollama.timeoutRange', { min: MIN_TIMEOUT, max: MAX_TIMEOUT })"
          >
            <input
              id="discover-ai-timeout"
              v-model.number="draft.localTimeoutSeconds"
              type="number"
              class="settings-control max-w-28"
              :min="MIN_TIMEOUT"
              :max="MAX_TIMEOUT"
              :aria-describedby="describedBy"
              :aria-invalid="invalid"
            />
          </SettingsField>
        </template>
      </div>
    </div>
  </section>
</template>
