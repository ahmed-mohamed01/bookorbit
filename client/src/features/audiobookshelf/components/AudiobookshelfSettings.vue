<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsPageHeader from '@/features/settings/SettingsPageHeader.vue'
import { currentAudiobookshelfRequest } from '../api/cached-settings'
import { useAudiobookshelfDraft } from '../composables/useAudiobookshelfDraft'
import { useAudiobookshelfLinkedBooks } from '../composables/useAudiobookshelfLinkedBooks'
import { useAudiobookshelfSettings } from '../composables/useAudiobookshelfSettings'
import AudiobookshelfConnection from './AudiobookshelfConnection.vue'
import AudiobookshelfLibraries from './AudiobookshelfLibraries.vue'
import AudiobookshelfLinkedBooks from './AudiobookshelfLinkedBooks.vue'
import AudiobookshelfScope from './AudiobookshelfScope.vue'
import AudiobookshelfSyncData from './AudiobookshelfSyncData.vue'

const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
const TEXT = 'settings.integrations.audiobookshelf.'
const { t } = useI18n()
const { settings, saving, error, fetchSettings, fetchLibraries, saveSettings } = useAudiobookshelfSettings()
const { loadAllBuckets, rescan } = useAudiobookshelfLinkedBooks()
const { draft, changedKeys, payload, reset, settle } = useAudiobookshelfDraft(settings)

/** Set while the page shows an earlier copy because the last load failed; `error` also covers a save. */
const outdated = ref(false)
const connected = computed(() => Boolean(settings.value?.serverUrl && settings.value.tokenConfigured))
const incomplete = computed(() => !draft.serverUrl.trim() || (!draft.apiToken.trim() && !settings.value?.tokenConfigured))

async function load(): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  await fetchSettings({ force: true })
  if (!isCurrent()) return
  outdated.value = error.value !== null
  if (connected.value) await fetchLibraries()
}

async function save(): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const first = !connected.value
  const changes = payload()
  // A first save states which books sync, so nothing starts that the page did not show.
  const sent = first ? { ...changes, enabled: draft.enabled } : changes
  const saved = await saveSettings(sent)
  if (!isCurrent()) return
  if (!saved) {
    toast.error(error.value ?? t(`${TEXT}saveFailed`))
    return
  }
  outdated.value = false
  settle(sent)
  toast.success(t(TEXT + (first ? 'connected' : 'saved')))
  // Books have to be matched before one can be turned on, and only a sync would do it otherwise.
  if (first) await rescan()
  else if ('enabled' in changes || 'excludedLibraryIds' in changes) await loadAllBuckets()
}

watch(settings, (value) => {
  if (!value) reset()
})

onMounted(load)
</script>

<template>
  <div class="space-y-6">
    <SettingsPageHeader
      v-if="!props.embedded"
      :title="t('settings.integrations.tabs.audiobookshelf')"
      :subtitle="t('settings.integrations.providerSubtitles.audiobookshelf')"
    />

    <SettingsLoadState v-if="settings && outdated" :error="t(`${TEXT}loadFailed`)" @retry="load" />

    <SettingsForm
      v-if="settings"
      :unsaved="changedKeys.length"
      :name="t('settings.integrations.tabs.audiobookshelf')"
      :saving="saving"
      :invalid="incomplete"
      @save="save"
      @discard="reset"
    >
      <AudiobookshelfConnection v-model="draft" />
      <AudiobookshelfScope v-model="draft.enabled" />
      <template v-if="connected">
        <AudiobookshelfSyncData v-model="draft" />
        <AudiobookshelfLibraries v-model="draft" />
      </template>
    </SettingsForm>
    <SettingsLoadState v-else :error="error ? t(`${TEXT}loadFailed`) : null" @retry="load" />

    <AudiobookshelfLinkedBooks v-if="connected" />
  </div>
</template>
