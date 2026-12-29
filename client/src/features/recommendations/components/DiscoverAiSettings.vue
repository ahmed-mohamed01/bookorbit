<script setup lang="ts">
// Fork: Settings › Fork settings › Discover. Admin only.
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2 } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsToggleField from '@/features/settings/components/SettingsToggleField.vue'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import {
  fetchWebListsSettings,
  fetchWebListsStatus,
  LOCAL_AI_JOBS,
  runWebLists,
  saveWebListsSettings,
  type LocalAiJob,
  type WebListsSettings,
  type WebListsStatus,
} from '../api/web-lists'

const MIN_TIMEOUT = 15
const MAX_TIMEOUT = 300

const emit = defineEmits<{ saved: [] }>()
const { t } = useI18n()
const saved = ref<WebListsSettings | null>(null)
const draft = ref<WebListsSettings | null>(null)
const status = ref<WebListsStatus | null>(null)
const loadFailed = ref(false)
const busy = ref(false)

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value))
const timeoutValid = computed(() => {
  const seconds = draft.value?.localTimeoutSeconds
  return Number.isInteger(seconds) && seconds! >= MIN_TIMEOUT && seconds! <= MAX_TIMEOUT
})
const lastRun = computed(() => {
  if (status.value?.running) return t('discoverAi.run.running')
  const last = status.value?.last
  if (!last) return t('discoverAi.run.never')
  const when = formatRelativeTimeFromNow(last.startedAt, { smallestUnit: 'minute' })
  if (last.stopped && last.stopped !== 'time') return t(`discoverAi.run.stopped.${last.stopped}`, { when })
  return t('discoverAi.run.last', { when, count: last.lists.length })
})

function keep(settings: WebListsSettings): void {
  const { enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds } = settings
  const kept = { enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds }
  saved.value = kept
  draft.value = { ...kept, localJobs: [...localJobs] }
}

async function load(): Promise<void> {
  loadFailed.value = false
  try {
    const [settings, current] = await Promise.all([fetchWebListsSettings(), fetchWebListsStatus().catch(() => null)])
    status.value = current
    keep(settings)
  } catch {
    loadFailed.value = true
  }
}

function setAddress(field: 'searchUrl' | 'modelUrl', event: Event): void {
  if (draft.value) draft.value[field] = (event.target as HTMLInputElement).value.trim() || null
}

function setJob(job: LocalAiJob, on: boolean): void {
  if (draft.value) draft.value.localJobs = LOCAL_AI_JOBS.filter((other) => (other === job ? on : draft.value!.localJobs.includes(other)))
}

async function save(): Promise<void> {
  if (!draft.value || !timeoutValid.value) return
  busy.value = true
  try {
    keep(await saveWebListsSettings(draft.value))
    emit('saved')
    toast.success(t('discoverAi.toast.saved'))
  } catch (error) {
    toast.error((error instanceof Error && error.message) || t('discoverAi.toast.saveFailed'))
  } finally {
    busy.value = false
  }
}

async function run(): Promise<void> {
  busy.value = true
  try {
    const { started } = await runWebLists()
    if (started) toast.success(t('discoverAi.toast.started'))
    else toast.error(t('discoverAi.toast.notStarted'))
    status.value = await fetchWebListsStatus()
  } catch {
    toast.error(t('discoverAi.toast.runFailed'))
  } finally {
    busy.value = false
  }
}

onMounted(() => void load())
</script>

<template>
  <section class="space-y-3" aria-labelledby="fork-discover-ai" data-testid="discover-ai-settings">
    <h3 id="fork-discover-ai" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{{ t('discoverAi.heading') }}</h3>

    <div v-if="loadFailed" class="flex flex-wrap items-center gap-3" role="alert">
      <p class="text-sm text-destructive">{{ t('discoverAi.loadFailed') }}</p>
      <Button size="sm" variant="outline" type="button" @click="load">{{ t('common.retry') }}</Button>
    </div>
    <div v-else-if="!draft" class="flex justify-center py-4">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>

    <form v-else class="divide-y divide-border rounded-lg border border-border bg-card shadow-xs" @submit.prevent="save">
      <div class="space-y-4 px-4 py-4">
        <SettingsToggleField
          v-model="draft.enabled"
          input-id="discover-ai-enabled"
          :label="t('discoverAi.enabled.label')"
          :brief="t('discoverAi.enabled.help')"
        />
        <SettingsField
          v-slot="{ describedBy }"
          input-id="discover-ai-search"
          :label="t('discoverAi.search.label')"
          :brief="t('discoverAi.search.help')"
        >
          <input
            id="discover-ai-search"
            type="url"
            class="input-field w-full"
            placeholder="http://192.168.1.10:8082"
            maxlength="500"
            :value="draft.searchUrl ?? ''"
            :aria-describedby="describedBy"
            @input="setAddress('searchUrl', $event)"
          />
        </SettingsField>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-xs text-muted-foreground" data-testid="discover-ai-last-run">{{ lastRun }}</p>
          <Button
            size="sm"
            variant="outline"
            type="button"
            :disabled="busy || dirty || !saved?.enabled || status?.running"
            data-testid="discover-ai-run"
            @click="run"
            >{{ t('discoverAi.run.now') }}</Button
          >
        </div>
      </div>

      <div class="space-y-4 px-4 py-4">
        <div>
          <p class="text-sm font-medium">{{ t('discoverAi.ollama.title') }}</p>
          <p class="mt-0.5 text-xs text-muted-foreground">
            {{ t('discoverAi.ollama.help') }}
            <RouterLink :to="{ name: 'settings-admin-ai' }" class="font-medium text-primary hover:underline">{{
              t('discoverAi.ollama.aiSettings')
            }}</RouterLink>
          </p>
        </div>
        <SettingsField
          v-slot="{ describedBy }"
          input-id="discover-ai-ollama"
          :label="t('discoverAi.ollama.address')"
          :brief="t('discoverAi.ollama.addressHelp')"
        >
          <input
            id="discover-ai-ollama"
            type="url"
            class="input-field w-full"
            placeholder="http://192.168.1.10:11434"
            maxlength="500"
            :value="draft.modelUrl ?? ''"
            :aria-describedby="describedBy"
            @input="setAddress('modelUrl', $event)"
          />
        </SettingsField>
        <div class="grid gap-4 sm:grid-cols-2">
          <SettingsField input-id="discover-ai-model" :label="t('discoverAi.ollama.model')">
            <input
              id="discover-ai-model"
              v-model.trim="draft.model"
              type="text"
              class="input-field w-full"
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
            :error="timeoutValid ? null : t('discoverAi.ollama.timeoutRange', { min: MIN_TIMEOUT, max: MAX_TIMEOUT })"
          >
            <input
              id="discover-ai-timeout"
              v-model.number="draft.localTimeoutSeconds"
              type="number"
              class="input-field w-full"
              :min="MIN_TIMEOUT"
              :max="MAX_TIMEOUT"
              :aria-describedby="describedBy"
              :aria-invalid="invalid"
            />
          </SettingsField>
        </div>
        <fieldset class="space-y-3" :disabled="!draft.modelUrl">
          <legend class="settings-label mb-2">{{ t('discoverAi.jobs.title') }}</legend>
          <SettingsToggleField
            v-for="job in LOCAL_AI_JOBS"
            :key="job"
            :input-id="`discover-ai-job-${job}`"
            :model-value="draft.localJobs.includes(job)"
            :disabled="!draft.modelUrl"
            :label="t(`discoverAi.jobs.${job}.label`)"
            :brief="t(`discoverAi.jobs.${job}.help`)"
            @update:model-value="setJob(job, $event)"
          />
        </fieldset>
      </div>

      <div class="flex justify-end px-4 py-3">
        <Button size="sm" type="submit" :disabled="busy || !dirty || !timeoutValid" data-testid="discover-ai-save">{{ t('common.save') }}</Button>
      </div>
    </form>
  </section>
</template>
