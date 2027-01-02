<script setup lang="ts">
// Fork: Settings › Fork settings › Discovery. Holds everything both old Discovery pages held, with one
// save bar. Each section shows only with the permission its own endpoints ask for.
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import DiscoverCriticSettings from '../components/DiscoverCriticSettings.vue'
import DiscoverReviewFetchingSettings from '../components/DiscoverReviewFetchingSettings.vue'
import DiscoverTasteRankingSettings from '../components/DiscoverTasteRankingSettings.vue'
import { useDiscoveryEnginePage } from '../composables/useDiscoveryEnginePage'
import DiscoverAiForDiscover from './DiscoverAiForDiscover.vue'
import DiscoverAiJobs from './DiscoverAiJobs.vue'
import DiscoverWebLists from './DiscoverWebLists.vue'
import DiscoveryConfigGate from './DiscoveryConfigGate.vue'
import DiscoveryEnableRow from './DiscoveryEnableRow.vue'
import DiscoveryPlaces from './DiscoveryPlaces.vue'
import DiscoverySources from './DiscoverySources.vue'

const { t } = useI18n()
const {
  allowed,
  canMetadata,
  canApp,
  config,
  configError,
  web,
  status,
  webFailed,
  timeoutValid,
  taste,
  tasteFailed,
  tasteModels,
  tasteModelsFailed,
  tasteEditing,
  tasteTestError,
  tasteUnsaved,
  critics,
  criticDraft,
  criticsFailed,
  reviews,
  reviewDraft,
  reviewsFailed,
  reviewSaveFailed,
  restartingGoodreads,
  unsaved,
  saving,
  invalid,
  blockedReason,
  canRun,
  loadSources,
  loadWeb,
  setJob,
  loadTaste,
  loadTasteModels,
  loadCritics,
  loadReviews,
  restartGoodreads,
  save,
  discard,
  run,
} = useDiscoveryEnginePage()
</script>

<template>
  <SettingsForm
    v-if="allowed"
    :unsaved="unsaved"
    :name="t('forkSettings.discovery.title')"
    :saving="saving || restartingGoodreads"
    :invalid="invalid"
    :blocked-reason="blockedReason ?? undefined"
    @save="save"
    @discard="discard"
  >
    <DiscoveryConfigGate v-if="canMetadata" :ready="Boolean(config)" :failed="configError === 'loadFailed'" @retry="loadSources">
      <DiscoveryEnableRow v-if="config" v-model="config" :disabled="saving" />
    </DiscoveryConfigGate>

    <section v-if="canApp" aria-labelledby="discover-picks-title">
      <SettingsStrip title-id="discover-picks-title" :title="t('discoverAi.picks.heading')" />
      <DiscoverAiForDiscover />
      <DiscoverTasteRankingSettings
        v-model="taste"
        v-model:editing="tasteEditing"
        :load-failed="tasteFailed"
        :saving="saving"
        :unsaved="tasteUnsaved"
        :models="tasteModels"
        :models-failed="tasteModelsFailed"
        :test-error="tasteTestError"
        @retry="loadTaste"
        @retry-models="loadTasteModels"
      />
    </section>

    <DiscoverySources v-if="canMetadata && config" v-model="config" :disabled="saving || !config.enabled" />

    <DiscoverCriticSettings v-if="canApp" v-model="criticDraft" :stored="critics" :load-failed="criticsFailed" @retry="loadCritics" />
    <DiscoverReviewFetchingSettings
      v-if="canApp"
      v-model="reviewDraft"
      :stored="reviews"
      :load-failed="reviewsFailed"
      :save-failed="reviewSaveFailed"
      :busy="saving || restartingGoodreads"
      @retry="loadReviews"
      @restart="restartGoodreads"
    />

    <template v-if="canApp">
      <div v-if="webFailed" role="alert" class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-4 text-sm text-destructive md:px-6">
        {{ t('discoverAi.loadFailed') }}
        <Button variant="outline" size="sm" type="button" @click="loadWeb">{{ t('common.retry') }}</Button>
      </div>
      <!-- Edits made while a save is on its way would be replaced by its answer. -->
      <fieldset v-else-if="web" class="contents" :disabled="saving">
        <DiscoverWebLists v-model="web" :status="status" :can-run="canRun" @run="run" />
        <DiscoverAiJobs v-model="web" :timeout-valid="timeoutValid" @job="setJob" />
      </fieldset>
      <div v-else class="border-t border-border px-4 py-4 md:px-6">
        <SettingsLoadState @retry="loadWeb" />
      </div>
    </template>

    <DiscoveryPlaces v-if="canMetadata && config" v-model="config" :disabled="saving || !config.enabled" />
  </SettingsForm>
</template>
