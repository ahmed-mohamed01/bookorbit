<script setup lang="ts">
// Fork: Settings › Fork settings › Lectern, for someone who runs the server.
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Server, Smartphone, Tablet, Trash2 } from '@lucide/vue'
import type { AbsorbSettingsSyncUser } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { useAuth } from '@/features/auth/composables/useAuth'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'
import { useAbsorbSettingsSync } from '../composables/useAbsorbSettingsSync'
import StoredCopyList from './StoredCopyList.vue'

const { t } = useI18n()
const { user: currentUser } = useAuth()
const { state, mine, loading, loadFailed, acting, load, setEnabled, purgeUser, purgeAll } = useAbsorbSettingsSync()
const { copies: myCopies, status: myCopiesStatus, busy: myCopiesBusy, load: loadMyCopies } = mine

const { draft, unsaved, reset } = useSettingsDraft(() => state.value && { enabled: state.value.enabled })
const saving = ref(false)

const userToPurge = ref<AbsorbSettingsSyncUser | null>(null)
const confirmingPurgeAll = ref(false)

onMounted(() => void load())

async function save(): Promise<void> {
  if (!draft.value) return
  saving.value = true
  if (await setEnabled(draft.value.enabled)) toast.success(t('forkSettings.saved'))
  else toast.error(t('absorbSettingsSync.toast.saveFailed'))
  saving.value = false
}

function nameOf(user: AbsorbSettingsSyncUser): string {
  return user.name || user.username
}

function askPurgeUser(user: AbsorbSettingsSyncUser): void {
  userToPurge.value = user
}

function cancelPurgeUser(): void {
  userToPurge.value = null
}

async function handlePurgeUser(): Promise<void> {
  const user = userToPurge.value
  if (!user) return
  const ok = await purgeUser(user.userId)
  userToPurge.value = null
  if (!ok) toast.error(t('absorbSettingsSync.toast.purgeFailed'))
}

function askPurgeAll(): void {
  confirmingPurgeAll.value = true
}

function cancelPurgeAll(): void {
  confirmingPurgeAll.value = false
}

async function handlePurgeAll(): Promise<void> {
  const ok = await purgeAll()
  confirmingPurgeAll.value = false
  if (!ok) toast.error(t('absorbSettingsSync.toast.purgeFailed'))
}
</script>

<template>
  <div v-if="draft && state" class="space-y-6" data-testid="absorb-settings-sync">
    <SettingsForm :unsaved="unsaved" :name="t('forkSettings.lectern.title')" :saving="saving" @save="save" @discard="reset">
      <section aria-labelledby="absorb-settings-sync-title">
        <SettingsStrip title-id="absorb-settings-sync-title" :title="t('absorbSettingsSync.heading')">
          <ToggleSwitch
            v-model="draft.enabled"
            :aria-label="t('absorbSettingsSync.enable.title')"
            aria-describedby="absorb-settings-sync-help"
            data-testid="absorb-settings-sync-toggle"
          />
        </SettingsStrip>
        <div class="flex flex-col gap-x-6 gap-y-3 px-4 py-4 md:px-6 @min-[40rem]:flex-row @min-[40rem]:items-center">
          <div
            class="flex shrink-0 items-center gap-2.5 self-start rounded-md bg-background px-3.5 py-2.5 transition-colors @min-[40rem]:self-auto"
            :class="draft.enabled ? 'text-primary' : 'text-muted-foreground'"
            aria-hidden="true"
          >
            <Smartphone :size="20" />
            <span class="w-7 border-t-2 border-dotted border-current" />
            <Server :size="20" />
            <span class="w-7 border-t-2 border-dotted border-current" />
            <Tablet :size="20" />
          </div>
          <p id="absorb-settings-sync-help" class="settings-prose text-xs text-muted-foreground">{{ t('absorbSettingsSync.enable.help') }}</p>
        </div>
      </section>
    </SettingsForm>

    <section aria-labelledby="absorb-settings-stored-title" class="@container overflow-clip rounded-lg border border-border bg-card shadow-xs">
      <SettingsStrip class="border-t-0" title-id="absorb-settings-stored-title" :title="t('absorbSettingsSync.stored')">
        <Button
          v-if="state.users.length"
          size="sm"
          variant="ghost"
          type="button"
          class="-my-1 -me-2 text-destructive hover:text-destructive"
          :disabled="acting"
          data-testid="absorb-settings-sync-purge-all"
          @click="askPurgeAll"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('absorbSettingsSync.purgeAll') }}
        </Button>
      </SettingsStrip>

      <p v-if="loadFailed" class="px-4 pt-3 text-xs text-destructive md:px-6" role="alert" data-testid="absorb-settings-sync-stale">
        {{ t('absorbSettingsSync.staleFailed') }}
      </p>
      <p v-if="state.users.length === 0" class="px-4 py-8 text-center text-sm text-muted-foreground md:px-6" data-testid="absorb-settings-sync-empty">
        {{ t('absorbSettingsSync.empty') }}
      </p>
      <div v-else class="divide-y divide-border">
        <template v-for="user in state.users" :key="user.userId">
          <div class="flex items-center gap-3.5 px-4 py-3 md:px-6" data-testid="absorb-settings-sync-user">
            <span
              class="grid size-8 shrink-0 place-items-center rounded-full bg-primary/15 text-[13px] font-semibold text-primary uppercase"
              aria-hidden="true"
              >{{ nameOf(user).charAt(0) }}</span
            >
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ nameOf(user) }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                {{
                  t('absorbSettingsSync.userMeta', {
                    when: formatRelativeTimeFromNow(user.updatedAt, { smallestUnit: 'minute' }),
                    size: formatBytes(user.bytes),
                  })
                }}
              </p>
              <p class="mt-0.5 text-xs break-words text-muted-foreground">
                {{
                  t('absorbSettingsSync.historyMeta', {
                    count: user.versions,
                    size: formatBytes(user.totalBytes),
                    device: user.lastDevice ?? t('absorbSettingsSync.unknownDevice'),
                  })
                }}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              type="button"
              class="shrink-0"
              :disabled="acting"
              data-testid="absorb-settings-sync-purge-user"
              @click="askPurgeUser(user)"
            >
              <Trash2 class="size-3.5" aria-hidden="true" />
              {{ t('absorbSettingsSync.purge') }}
            </Button>
          </div>
          <template v-if="user.userId === currentUser?.id">
            <div v-if="myCopiesStatus === 'failed'" class="flex flex-wrap items-center gap-3 px-4 py-3 md:px-6" role="alert">
              <p class="text-sm text-destructive">{{ t('absorbSettingsSync.mine.loadFailed') }}</p>
              <Button size="sm" variant="outline" type="button" :disabled="myCopiesBusy" @click="loadMyCopies">{{ t('common.retry') }}</Button>
            </div>
            <StoredCopyList v-else-if="myCopiesStatus === 'ready' && myCopies.length > 0" :copies="myCopies" :reload="load" class="sm:ps-11.5" />
          </template>
        </template>
      </div>
    </section>

    <ConfirmDialog
      :open="userToPurge !== null"
      :title="t('absorbSettingsSync.purgeUserDialog.title')"
      :description="t('absorbSettingsSync.purgeUserDialog.description', { name: userToPurge ? nameOf(userToPurge) : '' })"
      :confirm-label="t('absorbSettingsSync.purge')"
      :busy="acting"
      @confirm="handlePurgeUser"
      @cancel="cancelPurgeUser"
    />
    <ConfirmDialog
      :open="confirmingPurgeAll"
      :title="t('absorbSettingsSync.purgeAllDialog.title')"
      :description="t('absorbSettingsSync.purgeAllDialog.description')"
      :confirm-label="t('absorbSettingsSync.purgeAll')"
      :busy="acting"
      @confirm="handlePurgeAll"
      @cancel="cancelPurgeAll"
    />
  </div>
  <SettingsLoadState v-else :error="loading ? null : t('absorbSettingsSync.loadFailed')" @retry="load" />
</template>
