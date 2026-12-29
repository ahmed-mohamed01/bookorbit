<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission, type WebSerialKind } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { useWebSerialSettings } from '../composables/useWebSerialSettings'
import WebSerialDefaults from './settings/WebSerialDefaults.vue'
import WebSerialEngineCard from './settings/WebSerialEngineCard.vue'
import WebSerialLookupCard from './settings/WebSerialLookupCard.vue'
import WebSerialExtensionsSheet from './settings/WebSerialExtensionsSheet.vue'
import WebSerialEngineSheet from './settings/WebSerialEngineSheet.vue'
import WebSerialMangaSources from './settings/WebSerialMangaSources.vue'
import WebSerialNovelIndexCard from './settings/WebSerialNovelIndexCard.vue'
import WebSerialNovelSources from './settings/WebSerialNovelSources.vue'
import WebSerialNovelSourcesSheet from './settings/WebSerialNovelSourcesSheet.vue'
import { provideWebSerialSettings } from './settings/settingsContext'

const ENGINES: WebSerialKind[] = ['manga', 'novel']

const { t } = useI18n()
const { hasPermission } = usePermissions()
const { fetchLibraries } = useLibraries()
const state = useWebSerialSettings()
provideWebSerialSettings(state)
const { settings, loadError, saving, testing, testResults, testError, draft, lookupHealth, testingLookup, lookupTestError } = state

const canManage = computed(() => hasPermission(Permission.ManageAppSettings))
const editingKind = ref<WebSerialKind | null>(null)
const managingSources = ref<WebSerialKind | null>(null)
const showNovelIndex = computed(() => settings.value?.novel.engine === 'lnreader' && Boolean(settings.value.novel.url))

const connectedCount = computed(() => ENGINES.filter((kind) => urlOf(kind) && testResults.value[kind]?.ok && testError.value[kind] === null).length)

onMounted(load)

async function load() {
  if (!canManage.value) return
  await Promise.all([state.load(), fetchLibraries()])
  void state.loadMangaSources()
  void state.loadNovelSources()
}

function urlOf(kind: WebSerialKind): string | null {
  return settings.value?.[kind].url ?? null
}

function handleTest(kind: WebSerialKind) {
  void state.test(kind)
}

function handleTestLookup() {
  void state.runLookupTest()
}

function handleLookupEnabled(value: boolean) {
  draft.lookupEnabled = value
}

function handleEdit(kind: WebSerialKind) {
  editingKind.value = kind
}

function handleManage(kind: WebSerialKind) {
  managingSources.value = kind
}

function handleCloseManage() {
  managingSources.value = null
}

async function handleSourcesChanged() {
  if (managingSources.value === 'manga') {
    await state.loadMangaSources()
    if (!state.mangaSourcesError.value) state.pruneSelectedSources()
  }
}

function handleCloseSheet() {
  editingKind.value = null
}

async function handleSave() {
  if (await state.savePage()) toast.success(t('webSerials.settings.saved'))
  else toast.error(state.saveError.value ?? t('webSerials.settings.saveFailed'))
}

function handleDiscard() {
  state.discardPage()
}
</script>

<template>
  <p v-if="!canManage" class="text-sm text-muted-foreground">{{ t('webSerials.settings.noPermission') }}</p>
  <SettingsLoadState v-else-if="!settings" :error="loadError" @retry="load" />
  <div v-else class="space-y-6">
    <SettingsForm
      :unsaved="state.pageChangeCount.value"
      :name="t('forkSettings.settingsName')"
      :saving="saving"
      :invalid="state.pageInvalid.value"
      @save="handleSave"
      @discard="handleDiscard"
    >
      <section aria-labelledby="web-serials-engines">
        <SettingsStrip title-id="web-serials-engines" :title="t('webSerials.settings.engines')">
          <p class="shrink-0 text-xs text-muted-foreground tabular-nums">
            {{ t('webSerials.settings.connectedCount', { connected: connectedCount, total: ENGINES.length }) }}
          </p>
        </SettingsStrip>
        <div class="grid @min-[48rem]:grid-cols-2">
          <WebSerialEngineCard
            v-for="(kind, index) in ENGINES"
            :key="kind"
            :class="index ? 'border-t border-border @min-[48rem]:border-s @min-[48rem]:border-t-0' : ''"
            :kind="kind"
            :url="urlOf(kind)"
            :health="testResults[kind]"
            :testing="testing[kind]"
            :test-error="testError[kind]"
            :novel-engine="kind === 'novel' ? draft.novel.engine : undefined"
            @test="handleTest(kind)"
            @edit="handleEdit(kind)"
            @manage="handleManage(kind)"
          />
        </div>
      </section>
      <WebSerialMangaSources v-if="settings.manga.url" />
      <WebSerialNovelSources v-if="settings.novel.url && draft.novel.engine === 'lncrawl'" />
      <WebSerialLookupCard
        :enabled="draft.lookupEnabled"
        :health="lookupHealth"
        :testing="testingLookup"
        :test-error="lookupTestError"
        @test="handleTestLookup"
        @update:enabled="handleLookupEnabled"
      />
      <WebSerialDefaults :indexed="showNovelIndex" />
    </SettingsForm>
    <WebSerialNovelIndexCard v-if="showNovelIndex" />

    <WebSerialEngineSheet :kind="editingKind" @close="handleCloseSheet" />
    <WebSerialExtensionsSheet :open="managingSources === 'manga'" @close="handleCloseManage" @changed="handleSourcesChanged" />
    <WebSerialNovelSourcesSheet :open="managingSources === 'novel'" @close="handleCloseManage" @changed="handleSourcesChanged" />
  </div>
</template>
