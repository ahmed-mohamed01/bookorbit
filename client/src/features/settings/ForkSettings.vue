<script setup lang="ts">
// Fork: Settings › Fork settings › Edition sync. Readers see their own books, admins also the server's schedule.
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import EditionSyncAdminSettings from '@/features/edition-sync/components/EditionSyncAdminSettings.vue'
import EditionSyncBooksList from '@/features/edition-sync/components/EditionSyncBooksList.vue'
import EditionSyncIndexingCard from '@/features/edition-sync/components/EditionSyncIndexingCard.vue'
import EditionSyncSettings from '@/features/edition-sync/components/EditionSyncSettings.vue'
import { provideEditionSyncAdmin } from '@/features/edition-sync/composables/useEditionSyncAdmin'
import { useEditionSyncSettings } from '@/features/edition-sync/composables/useEditionSyncSettings'
import SettingsForm from './fork/SettingsForm.vue'
import SettingsLoadState from './fork/SettingsLoadState.vue'
import SettingsStrip from './fork/SettingsStrip.vue'
import { useSettingsDraft } from './fork/useSettingsDraft'

const { t } = useI18n()
const { hasPermission } = usePermissions()
const mine = useEditionSyncSettings()
const admin = provideEditionSyncAdmin()
const { runActive } = admin

const booksList = ref<InstanceType<typeof EditionSyncBooksList> | null>(null)
const canUse = computed(() => hasPermission(Permission.EditionSync))
const canAdmin = computed(() => hasPermission(Permission.ManageAppSettings))

const {
  draft: mineDraft,
  changes: mineChanges,
  unsaved: mineUnsaved,
  reset: resetMine,
} = useSettingsDraft(() => {
  const stored = mine.settings.value
  return stored && { enabled: stored.enabled, bookSyncMode: stored.bookSyncMode }
})
const {
  draft: serverDraft,
  changes: serverChanges,
  unsaved: serverUnsaved,
  reset: resetServer,
} = useSettingsDraft(() => {
  const stored = admin.settings.value
  return (
    stored && {
      enabled: stored.enabled,
      cronExpression: stored.cronExpression,
      runHours: stored.runHours,
      onFilesChanged: stored.onFilesChanged,
    }
  )
})

/** Both requests answered at least once, so the page appears whole. */
const loaded = ref(false)
const saving = ref(false)
const scheduleValid = ref(true)
/** Counts discards, which start the schedule field over with its stored choice. */
const discards = ref(0)

const adminFailed = computed(() => canAdmin.value && !admin.settings.value)
const serverOff = computed(() =>
  serverDraft.value ? !serverDraft.value.enabled && !admin.settings.value?.enabled : mine.settings.value?.disabledReason === 'server_disabled',
)
const readerOff = computed(() => !canAdmin.value && serverOff.value)
/** An admin keeps their own section until the switch is saved as off, and after that while it holds an edit. */
const showMine = computed(() => canUse.value && (!serverOff.value || mineUnsaved.value > 0))
const showBooks = computed(() => {
  const reason = mine.settings.value?.disabledReason
  return canUse.value && !!mine.settings.value && reason !== 'server_disabled' && reason !== 'permission_denied'
})

async function load(): Promise<void> {
  loaded.value = false
  await Promise.all([canAdmin.value ? admin.load() : null, canUse.value ? mine.fetchSettings() : null])
  loaded.value = true
}

function retryMine(): void {
  void mine.fetchSettings({ force: true })
}

function retryAdmin(): void {
  void admin.load()
}

function handleScheduleValid(valid: boolean): void {
  scheduleValid.value = valid
}

function discard(): void {
  resetMine()
  resetServer()
  discards.value++
}

async function saveServer(): Promise<boolean> {
  if (!serverUnsaved.value || (await admin.saveSchedule(serverChanges.value))) return true
  toast.error(t('editionSync.admin.toast.scheduleFailed'), { description: admin.error.value ?? undefined })
  return false
}

async function saveMine(): Promise<boolean> {
  if (!mineUnsaved.value || (await mine.saveSettings(mineChanges.value))) return true
  toast.error(mine.error.value ?? t('editionSync.user.toast.saveFailed'))
  return false
}

async function save(): Promise<void> {
  saving.value = true
  const [serverChanged, mineChanged] = [serverUnsaved.value > 0, mineUnsaved.value > 0]
  const serverSaved = await saveServer()
  const mineSaved = await saveMine()
  // The server switch decides what a reader's own settings come to. A save of those answers that itself,
  // and after a failed one this could take the edits with it.
  if (serverChanged && serverSaved && !mineChanged && canUse.value) await mine.fetchSettings({ force: true })
  saving.value = false
  if (serverSaved && mineSaved) toast.success(t('editionSync.user.toast.saved'))
  if ((serverChanged && serverSaved) || (mineChanged && mineSaved)) await booksList.value?.load()
}

onMounted(load)
</script>

<template>
  <p v-if="!canUse && !canAdmin" class="text-sm text-muted-foreground">{{ t('editionSync.fork.empty') }}</p>
  <SettingsLoadState v-else-if="!loaded" />
  <div v-else class="space-y-6">
    <SettingsLoadState v-if="adminFailed" :error="t('forkSettings.editionSync.serverLoadFailed')" @retry="retryAdmin" />

    <section v-if="readerOff" class="overflow-clip rounded-lg border border-border bg-card shadow-xs" aria-labelledby="edition-sync-off-title">
      <SettingsStrip class="border-t-0" title-id="edition-sync-off-title" :title="t('editionSync.user.title')" />
      <p class="px-4 py-6 text-sm text-muted-foreground md:px-6" data-testid="edition-sync-server-disabled">
        {{ t('editionSync.user.serverDisabled') }}
      </p>
    </section>

    <SettingsForm
      v-else-if="serverDraft || showMine"
      :unsaved="mineUnsaved + serverUnsaved"
      :name="t('forkSettings.editionSync.title')"
      :saving="saving"
      :invalid="!scheduleValid"
      @save="save"
      @discard="discard"
    >
      <section v-if="serverDraft" aria-labelledby="edition-sync-server-title" data-section="server">
        <SettingsStrip title-id="edition-sync-server-title" :title="t('editionSync.admin.enabled.title')">
          <ToggleSwitch
            v-model="serverDraft.enabled"
            :aria-label="t('editionSync.admin.enabled.label')"
            aria-describedby="edition-sync-server-help"
            data-testid="edition-sync-admin-enabled"
          />
        </SettingsStrip>
        <p id="edition-sync-server-help" class="px-4 py-4 text-xs text-muted-foreground md:px-6">{{ t('editionSync.admin.enabled.description') }}</p>
      </section>

      <template v-if="showMine">
        <EditionSyncSettings v-if="mineDraft" v-model="mineDraft" />
        <section v-else aria-labelledby="edition-sync-failed-title">
          <SettingsStrip title-id="edition-sync-failed-title" :title="t('editionSync.user.title')" />
          <div class="flex flex-wrap items-center gap-3 px-4 py-4 text-sm text-destructive md:px-6" role="alert">
            {{ mine.error.value ?? t('editionSync.errors.settingsLoadFailed') }}
            <Button variant="outline" size="sm" type="button" @click="retryMine">{{ t('common.retry') }}</Button>
          </div>
        </section>
      </template>

      <EditionSyncAdminSettings v-if="serverDraft" :key="discards" v-model="serverDraft" @update:valid="handleScheduleValid" />
    </SettingsForm>

    <EditionSyncIndexingCard v-if="canAdmin && !adminFailed" />
    <EditionSyncBooksList v-if="showBooks" ref="booksList" :run-active="runActive" />
  </div>
</template>
