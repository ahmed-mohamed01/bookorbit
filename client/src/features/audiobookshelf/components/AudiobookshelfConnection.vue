<script setup lang="ts">
// The server and token on one side, what syncing is doing on the other.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2, RefreshCw, TriangleAlert, Unlink } from '@lucide/vue'
import { toast } from 'vue-sonner'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import { SECRET_INPUT_ATTRS } from '@/lib/secret-input'
import { currentAudiobookshelfRequest } from '../api/cached-settings'
import type { AudiobookshelfDraft } from '../composables/useAudiobookshelfDraft'
import { useAudiobookshelfSettings } from '../composables/useAudiobookshelfSettings'
import { useAudiobookshelfSync } from '../composables/useAudiobookshelfSync'
import AudiobookshelfSyncProgress from './AudiobookshelfSyncProgress.vue'

const TEXT = 'settings.integrations.audiobookshelf.'
const draft = defineModel<AudiobookshelfDraft>({ required: true })
const { t } = useI18n()
const { settings, saving, testing, error, testConnection, disconnect, fetchSettings } = useAudiobookshelfSettings()
const { syncing, syncMode, error: syncError, syncNow, syncAll, fullResync } = useAudiobookshelfSync()

const tokenVisible = ref(false)
const testResult = ref<{ success: boolean; username?: string; error?: string } | null>(null)
const disconnectOpen = ref(false)

const connected = computed(() => Boolean(settings.value?.serverUrl && settings.value.tokenConfigured))
const refused = computed(() => connected.value && settings.value?.tokenRejected === true)
const canTest = computed(() => Boolean(draft.value.serverUrl.trim() && (draft.value.apiToken.trim() || settings.value?.tokenConfigured)))
/** From the saved choice, since that is what a sync started now would follow. */
const chosenOnly = computed(() => settings.value?.enabled === false)
const nothingChosen = computed(() => chosenOnly.value && settings.value?.selectedBookCount === 0)
const state = computed(() =>
  refused.value
    ? { label: t(`${TEXT}connection.refused`), icon: TriangleAlert, tone: 'text-warning' }
    : connected.value
      ? { label: t(`${TEXT}connection.on`), icon: CheckCircle2, tone: 'text-primary' }
      : { label: t(`${TEXT}connection.off`), icon: AlertCircle, tone: 'text-muted-foreground' },
)
const lastSync = computed(() =>
  settings.value?.lastSyncedAt
    ? t(`${TEXT}run.last`, { when: formatRelativeTimeFromNow(settings.value.lastSyncedAt, { smallestUnit: 'minute' }) })
    : t(`${TEXT}run.never`),
)
const coverage = computed(() => (chosenOnly.value ? t(`${TEXT}run.chosen`, { count: settings.value?.selectedBookCount ?? 0 }) : t(`${TEXT}run.all`)))
const testText = computed(() => {
  if (!testResult.value) return null
  const { success, username, error: reason } = testResult.value
  if (!success) return reason ?? t(`${TEXT}connection.testFailed`)
  return username ? t(`${TEXT}connection.testOk`, { name: username }) : t(`${TEXT}connection.testOkPlain`)
})

watch([() => draft.value.serverUrl, () => draft.value.apiToken], () => {
  testResult.value = null
})

function toggleToken(): void {
  tokenVisible.value = !tokenVisible.value
}

async function test(): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const serverUrl = draft.value.serverUrl.trim()
  const apiToken = draft.value.apiToken.trim()
  const wasRefused = refused.value
  const result = await testConnection({ serverUrl, ...(apiToken ? { apiToken } : {}) })
  if (!isCurrent()) return
  testResult.value = result
  // The saved token working again ends the wait, which only the settings know.
  if (testResult.value.success && wasRefused) await fetchSettings({ force: true })
}

async function run(start: () => Promise<boolean>, doneKey: string): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const succeeded = await start()
  if (!isCurrent()) return
  if (succeeded) toast.success(t(TEXT + doneKey))
  else toast.error(syncError.value ?? t(`${TEXT}run.failed`))
}

function handleSyncNow(): void {
  void run(syncNow, 'run.done')
}

function handleSyncAll(): void {
  void run(syncAll, 'run.done')
}

function handleFullResync(): void {
  void run(fullResync, 'run.doneFull')
}

function askDisconnect(): void {
  disconnectOpen.value = true
}

function closeDisconnect(): void {
  disconnectOpen.value = false
}

async function confirmDisconnect(): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  if (await disconnect()) {
    toast.success(t(`${TEXT}connection.disconnected`))
    await fetchSettings({ force: true })
  } else if (isCurrent()) toast.error(error.value ?? t(`${TEXT}connection.disconnectFailed`))
  closeDisconnect()
}
</script>

<template>
  <section aria-labelledby="audiobookshelf-connection-title">
    <SettingsStrip title-id="audiobookshelf-connection-title" :title="t(`${TEXT}connection.title`)">
      <p data-testid="connection-status" class="flex shrink-0 items-center gap-1.5 text-xs font-medium" :class="state.tone">
        <component :is="state.icon" :size="14" aria-hidden="true" />
        {{ state.label }}
      </p>
    </SettingsStrip>
    <p
      v-if="refused"
      role="alert"
      data-testid="token-refused"
      class="flex items-start gap-2.5 border-b border-warning/30 bg-warning/10 px-4 py-3 text-[13px] text-foreground md:px-6"
    >
      <TriangleAlert :size="16" class="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
      <span class="settings-prose">{{ t(`${TEXT}connection.refusedDetail`) }}</span>
    </p>
    <div class="grid" :class="{ '@min-[48rem]:grid-cols-2': connected }">
      <div class="flex min-w-0 flex-col gap-4 px-4 py-4 md:px-6 md:pb-5" :class="{ '@min-[48rem]:max-w-xl': !connected }">
        <SettingsField
          v-slot="{ describedBy }"
          input-id="audiobookshelf-server-url"
          :label="t(`${TEXT}connection.url`)"
          :brief="t(`${TEXT}connection.urlHint`)"
        >
          <input
            id="audiobookshelf-server-url"
            v-model="draft.serverUrl"
            type="url"
            inputmode="url"
            autocomplete="url"
            placeholder="https://audiobooks.example.com"
            class="settings-control"
            :aria-describedby="describedBy"
          />
        </SettingsField>
        <SettingsField
          v-slot="{ describedBy }"
          input-id="audiobookshelf-token"
          :label="t(`${TEXT}connection.token`)"
          :brief="t(`${TEXT}connection.tokenHint`)"
        >
          <div class="flex gap-2">
            <input
              id="audiobookshelf-token"
              v-model="draft.apiToken"
              v-bind="SECRET_INPUT_ATTRS"
              type="text"
              class="settings-control min-w-0 flex-1"
              :class="{ 'input-secret': !tokenVisible }"
              :placeholder="t(TEXT + (settings?.tokenConfigured ? 'connection.tokenKeep' : 'connection.tokenPaste'))"
              :aria-describedby="describedBy"
            />
            <Button
              variant="outline"
              size="icon"
              type="button"
              :aria-label="t(TEXT + (tokenVisible ? 'connection.hideToken' : 'connection.showToken'))"
              @click="toggleToken"
            >
              <EyeOff v-if="tokenVisible" :size="15" aria-hidden="true" />
              <Eye v-else :size="15" aria-hidden="true" />
            </Button>
          </div>
        </SettingsField>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="outline" size="sm" type="button" :disabled="testing || saving || !canTest" @click="test">
            <Loader2 v-if="testing" :size="13" class="animate-spin" aria-hidden="true" />
            <CheckCircle2 v-else :size="13" aria-hidden="true" />
            {{ t(`${TEXT}connection.test`) }}
          </Button>
          <p v-if="testText" role="status" class="min-w-0 flex-1 text-xs" :class="testResult?.success ? 'text-primary' : 'text-destructive'">
            {{ testText }}
          </p>
        </div>
      </div>

      <div
        v-if="connected"
        class="flex min-w-0 flex-col gap-3 border-t border-border px-4 py-4 md:px-6 md:pb-5 @min-[48rem]:border-s @min-[48rem]:border-t-0"
      >
        <div>
          <h4 class="settings-label">{{ t(`${TEXT}run.title`) }}</h4>
          <p class="mt-1.5 text-sm font-medium text-foreground" data-testid="sync-coverage">{{ coverage }}</p>
          <p class="text-xs text-muted-foreground" data-testid="last-sync">{{ lastSync }}</p>
        </div>
        <p v-if="settings?.lastSyncError && !refused" data-testid="last-sync-error" class="flex items-start gap-1.5 text-xs text-destructive">
          <AlertCircle :size="14" class="mt-px shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words">{{ settings.lastSyncError }}</span>
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            size="sm"
            type="button"
            :disabled="syncing || nothingChosen"
            :title="nothingChosen ? t(`${TEXT}run.nowBlocked`) : undefined"
            @click="handleSyncNow"
          >
            <Loader2 v-if="syncMode === 'incremental'" :size="13" class="animate-spin" aria-hidden="true" />
            <RefreshCw v-else :size="13" aria-hidden="true" />
            {{ t(`${TEXT}run.now`) }}
          </Button>
          <Button v-if="chosenOnly" variant="outline" size="sm" type="button" :disabled="syncing" @click="handleSyncAll">
            <Loader2 v-if="syncMode === 'all'" :size="13" class="animate-spin" aria-hidden="true" />
            {{ t(`${TEXT}run.everything`) }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            :disabled="syncing || nothingChosen"
            :title="t(TEXT + (nothingChosen ? 'run.nowBlocked' : 'run.fullHint'))"
            @click="handleFullResync"
          >
            <Loader2 v-if="syncMode === 'full'" :size="13" class="animate-spin" aria-hidden="true" />
            {{ t(`${TEXT}run.full`) }}
          </Button>
        </div>
        <p v-if="nothingChosen" class="text-xs text-muted-foreground">{{ t(`${TEXT}run.nowBlocked`) }}</p>
        <AudiobookshelfSyncProgress />
        <Button
          variant="ghost"
          size="sm"
          type="button"
          class="-ms-3 mt-auto self-start text-destructive hover:text-destructive"
          :disabled="saving || syncing"
          @click="askDisconnect"
        >
          <Unlink :size="13" aria-hidden="true" />
          {{ t(`${TEXT}connection.disconnect`) }}
        </Button>
      </div>
    </div>
    <ConfirmDialog
      :open="disconnectOpen"
      :title="t(`${TEXT}connection.disconnectTitle`)"
      :description="t(`${TEXT}connection.disconnectText`)"
      :confirm-label="t(`${TEXT}connection.disconnect`)"
      :cancel-label="t(`${TEXT}connection.keep`)"
      :busy="saving"
      @confirm="confirmDisconnect"
      @cancel="closeDisconnect"
    />
  </section>
</template>
