<script setup lang="ts">
// Fork: Settings › Fork settings › Discovery. Admin only. One save bar covers both parts.
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import DiscoverCriticSettings from '../components/DiscoverCriticSettings.vue'
import DiscoverTasteRankingSettings from '../components/DiscoverTasteRankingSettings.vue'
import { useCriticSitesSettings } from '../composables/useCriticSitesSettings'
import { useTasteRankingSettings } from '../composables/useTasteRankingSettings'

const { t } = useI18n()
const { hasPermission } = usePermissions()
const allowed = computed(() => hasPermission(Permission.ManageAppSettings))
const {
  draft: taste,
  loadFailed: tasteFailed,
  unsaved: tasteUnsaved,
  invalid,
  discard: discardTaste,
  load: loadTaste,
  save: saveTaste,
} = useTasteRankingSettings()
const {
  saved: critics,
  draft: criticSites,
  loadFailed: criticsFailed,
  unsaved: criticsUnsaved,
  discard: discardCritics,
  load: loadCritics,
  save: saveCritics,
} = useCriticSitesSettings()

const loading = ref(true)
const saving = ref(false)
const unsaved = computed(() => tasteUnsaved.value + criticsUnsaved.value)

async function attempt(save: () => Promise<void>, failure: string): Promise<boolean> {
  try {
    await save()
    return true
  } catch {
    toast.error(t(failure))
    return false
  }
}

async function save(): Promise<void> {
  if (!unsaved.value || saving.value || invalid.value) return
  saving.value = true
  const results = await Promise.all([
    tasteUnsaved.value ? attempt(saveTaste, 'discoverAi.toast.saveFailed') : true,
    criticsUnsaved.value ? attempt(saveCritics, 'discoverCritics.saveFailed') : true,
  ])
  saving.value = false
  if (results.every(Boolean)) toast.success(t('forkSettings.saved'))
}

function discard(): void {
  discardTaste()
  discardCritics()
}

onMounted(async () => {
  if (!allowed.value) return
  await Promise.all([loadTaste(), loadCritics()])
  loading.value = false
})
</script>

<template>
  <template v-if="allowed">
    <SettingsLoadState v-if="loading" />
    <SettingsForm
      v-else
      :unsaved="unsaved"
      :name="t('forkSettings.discovery.title')"
      :saving="saving"
      :invalid="invalid"
      @save="save"
      @discard="discard"
    >
      <DiscoverTasteRankingSettings v-model="taste" :load-failed="tasteFailed" :saving="saving" @retry="loadTaste" />
      <DiscoverCriticSettings v-model="criticSites" :stored="critics" :load-failed="criticsFailed" @retry="loadCritics" />
    </SettingsForm>
  </template>
</template>
