// Fork: the state and saves of Settings › Fork settings › Discovery.
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission, type DiscoveryConfig } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useDiscoveryConfig } from '@/features/settings/composables/useDiscoveryConfig'
import { useCriticSitesSettings } from './useCriticSitesSettings'
import { useReviewFetchingSettings } from './useReviewFetchingSettings'
import { useTasteRankingSettings } from './useTasteRankingSettings'
import { MAX_TIMEOUT, MIN_TIMEOUT, useWebListsSettings } from './useWebListsSettings'
import { countChanges } from '../settings/count-changes'

export function useDiscoveryEnginePage() {
  const { t } = useI18n()
  const { hasPermission } = usePermissions()
  const canMetadata = computed(() => hasPermission(Permission.ManageMetadataConfig))
  const canApp = computed(() => hasPermission(Permission.ManageAppSettings))
  const allowed = computed(() => canMetadata.value || canApp.value)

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
  const {
    draft: taste,
    loadFailed: tasteFailed,
    models: tasteModels,
    modelsFailed: tasteModelsFailed,
    editing: tasteEditing,
    testError: tasteTestError,
    unsaved: tasteUnsaved,
    invalid: tasteInvalid,
    discard: discardTaste,
    load: loadTaste,
    loadModels: loadTasteModels,
    save: saveTaste,
  } = useTasteRankingSettings()
  const {
    saved: critics,
    draft: criticDraft,
    loadFailed: criticsFailed,
    unsaved: criticsUnsaved,
    discard: discardCritics,
    load: loadCritics,
    save: saveCritics,
  } = useCriticSitesSettings()
  const {
    saved: reviews,
    draft: reviewDraft,
    loadFailed: reviewsFailed,
    saveFailed: reviewSaveFailed,
    unsaved: reviewsUnsaved,
    invalid: reviewsInvalid,
    discard: discardReviews,
    load: loadReviews,
    save: saveReviews,
    restart: restartGoodreads,
    restarting: restartingGoodreads,
  } = useReviewFetchingSettings()

  /** The composable keeps its saved copy to itself, and the save bar has to count against one. */
  const savedConfig = shallowRef<DiscoveryConfig>()
  const configChanges = computed(() => (canMetadata.value && savedConfig.value ? countChanges(savedConfig.value, config.value) : 0))
  const webChanges = computed(() => (canApp.value && savedWeb.value ? countChanges(savedWeb.value, web.value) : 0))
  const unsaved = computed(() => configChanges.value + webChanges.value + tasteUnsaved.value + criticsUnsaved.value + reviewsUnsaved.value)
  const savingParts = ref(false)
  const saving = computed(() => savingParts.value || configBusy.value || webSaving.value)
  /** A stored state nobody changed holds back no other part of the page. */
  const noSource = computed(
    () => configChanges.value > 0 && Boolean(config.value?.enabled && !config.value.audible.enabled && !config.value.goodreads.enabled),
  )
  const invalid = computed(() => noSource.value || (canApp.value && (tasteInvalid.value || reviewsInvalid.value || !timeoutValid.value)))
  const blockedReason = computed(() => {
    if (noSource.value) return t('discover.settings.noSource')
    if (canApp.value && tasteInvalid.value) return t('discoverAi.taste.chooseFirst')
    if (canApp.value && !timeoutValid.value) return t('discoverAi.ollama.timeoutRange', { min: MIN_TIMEOUT, max: MAX_TIMEOUT })
    if (canApp.value && reviewsInvalid.value) return t('discoverAi.saveBlocked.reviews')
    return null
  })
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

  async function saveTastePart(): Promise<boolean> {
    if (await saveTaste()) return true
    toast.error(t('discoverAi.toast.saveFailed'))
    return false
  }

  async function attempt(save: () => Promise<unknown>, failure: string): Promise<boolean> {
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
    savingParts.value = true
    const saveWebPart = webChanges.value > 0
    const previousSearchUrl = savedWeb.value?.searchUrl
    try {
      const results = await Promise.all([
        configChanges.value ? saveSources() : true,
        saveWebPart ? saveWebLists() : true,
        tasteUnsaved.value ? saveTastePart() : true,
        criticsUnsaved.value ? attempt(saveCritics, 'discoverCritics.saveFailed') : true,
        reviewsUnsaved.value ? saveReviews() : true,
      ])
      if (saveWebPart && results[1] && savedWeb.value?.searchUrl !== previousSearchUrl) await loadCritics()
      if (results.every(Boolean)) toast.success(t('forkSettings.saved'))
    } finally {
      savingParts.value = false
    }
  }

  function discard(): void {
    if (savedConfig.value) discardConfig()
    discardWeb()
    discardTaste()
    discardCritics()
    discardReviews()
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
    if (canMetadata.value) void loadSources()
    if (canApp.value) {
      void loadWeb()
      void loadTaste()
      void loadCritics()
      void loadReviews()
    }
  })

  return {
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
  }
}
