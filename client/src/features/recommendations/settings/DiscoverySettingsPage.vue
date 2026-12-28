<script setup lang="ts">
// Fork: Settings › Library › Discovery. Shown instead of upstream's DiscoverySettings.vue, with the same
// settings, and the web lists and Ollama settings for app admins. One save bar covers both.
import { computed, onMounted, shallowRef, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission, type DiscoveryConfig } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useDiscoveryConfig } from '@/features/settings/composables/useDiscoveryConfig'
import FieldRulesSaveBar from '@/features/settings/metadata-preferences/components/FieldRulesSaveBar.vue'
import { useLeaveWarning } from '@/features/settings/fork/useLeaveWarning'
import { useWebListsSettings } from '../composables/useWebListsSettings'
import { countChanges } from './count-changes'
import DiscoverAiJobs from './DiscoverAiJobs.vue'
import DiscoverWebLists from './DiscoverWebLists.vue'
import DiscoveryPlaces from './DiscoveryPlaces.vue'
import DiscoverySources from './DiscoverySources.vue'

const { t } = useI18n()
const { hasPermission } = usePermissions()
const canManage = computed(() => hasPermission(Permission.ManageMetadataConfig))
const canManageApp = computed(() => canManage.value && hasPermission(Permission.ManageAppSettings))

const form = useTemplateRef<HTMLFormElement>('form')
const { draft: config, busy: configBusy, error: configError, discard: discardConfig, load: loadConfig, save: saveConfig } = useDiscoveryConfig()
const {
  saved: savedWeb,
  draft: web,
  status,
  loadFailed: webFailed,
  saving: webSaving,
  starting,
  timeoutValid,
  discard: discardWeb,
  load: loadWeb,
  setJob,
  save: saveWeb,
  run: runWeb,
} = useWebListsSettings()

/** The composable keeps its saved copy to itself, and the save bar has to count against one. */
const savedConfig = shallowRef<DiscoveryConfig>()
const configChanges = computed(() => (savedConfig.value ? countChanges(savedConfig.value, config.value) : 0))
const webChanges = computed(() => (savedWeb.value ? countChanges(savedWeb.value, web.value) : 0))
const changes = computed(() => configChanges.value + webChanges.value)
const saving = computed(() => configBusy.value || webSaving.value)
useLeaveWarning(() => changes.value > 0)

const noSource = computed(() => Boolean(config.value?.enabled && !config.value.audible.enabled && !config.value.goodreads.enabled))
const canRun = computed(() => Boolean(savedWeb.value?.enabled) && webChanges.value === 0 && !saving.value && !starting.value)

function rememberConfig(): void {
  savedConfig.value = config.value && (JSON.parse(JSON.stringify(config.value)) as DiscoveryConfig)
}

async function loadSources(): Promise<void> {
  if (await loadConfig()) rememberConfig()
}

async function saveSources(): Promise<boolean> {
  if (await saveConfig()) {
    rememberConfig()
    return true
  }
  toast.error(t('discover.settings.saveFailed'))
  return false
}

async function saveWebLists(): Promise<boolean> {
  try {
    await saveWeb()
    return true
  } catch (error) {
    toast.error((error instanceof Error && error.message) || t('discoverAi.toast.saveFailed'))
    return false
  }
}

async function save(): Promise<void> {
  if (!changes.value || saving.value || noSource.value || !timeoutValid.value || !form.value?.reportValidity()) return
  const results = await Promise.all([configChanges.value ? saveSources() : true, webChanges.value ? saveWebLists() : true])
  if (results.every(Boolean)) toast.success(t('discover.settings.saved'))
}

function discard(): void {
  discardConfig()
  discardWeb()
}

async function run(): Promise<void> {
  try {
    if (await runWeb()) toast.success(t('discoverAi.toast.started'))
    else toast.error(t('discoverAi.toast.notStarted'))
  } catch {
    toast.error(t('discoverAi.toast.runFailed'))
  }
}

onMounted(() => {
  if (canManage.value) void loadSources()
  if (canManageApp.value) void loadWeb()
})
</script>

<template>
  <template v-if="canManage">
    <div v-if="configError === 'loadFailed'" role="alert" class="settings-error-state flex items-center justify-between gap-3">
      {{ t('discover.settings.loadFailed') }}
      <Button variant="outline" size="sm" @click="loadSources">{{ t('common.retry') }}</Button>
    </div>
    <p v-else-if="!config || (canManageApp && !web && !webFailed)" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>

    <!-- overflow-clip, not hidden: hidden would stop the save bar sticking to the page. -->
    <form v-else ref="form" class="@container overflow-clip rounded-lg border border-border bg-card shadow-xs" @submit.prevent="save">
      <div class="flex items-start justify-between gap-6 px-4 py-4 md:px-6">
        <div class="min-w-0">
          <label for="discovery-enabled" class="cursor-pointer text-sm font-semibold text-foreground">{{ t('discover.settings.enable') }}</label>
          <p id="discovery-enabled-hint" class="settings-hint max-w-[80ch]">{{ t('discover.admin') }}</p>
        </div>
        <ToggleSwitch id="discovery-enabled" v-model="config.enabled" :disabled="saving" aria-describedby="discovery-enabled-hint" />
      </div>

      <DiscoverySources v-model="config" :disabled="saving || !config.enabled" />
      <DiscoveryPlaces v-model="config" :disabled="saving || !config.enabled" />

      <template v-if="canManageApp">
        <div
          v-if="webFailed"
          role="alert"
          class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-4 text-sm text-destructive md:px-6"
        >
          {{ t('discoverAi.loadFailed') }}
          <Button variant="outline" size="sm" type="button" @click="loadWeb">{{ t('common.retry') }}</Button>
        </div>
        <!-- Edits made while a save is on its way would be replaced by its answer. -->
        <fieldset v-else-if="web" class="contents" :disabled="saving">
          <DiscoverWebLists v-model="web" :status="status" :can-run="canRun" @run="run" />
          <DiscoverAiJobs v-model="web" :timeout-valid="timeoutValid" @job="setJob" />
        </fieldset>
      </template>

      <!-- The save bar's button is not a submit button, and Enter in a field needs one. -->
      <button type="submit" hidden />
      <FieldRulesSaveBar
        :dirty="changes > 0"
        :unsaved-count="changes"
        :scope-name="t('discover.settings.title')"
        :saving="saving"
        :blocked="noSource || !timeoutValid"
        @save="save"
        @discard="discard"
      />
    </form>
  </template>
</template>
