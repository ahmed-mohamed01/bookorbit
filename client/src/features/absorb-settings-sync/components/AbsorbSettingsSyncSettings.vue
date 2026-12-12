<script setup lang="ts">
// Fork: Settings › Fork settings › Lectern settings sync. Admin only.
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2, Trash2 } from '@lucide/vue'
import type { AbsorbSettingsSyncUser } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useAuth } from '@/features/auth/composables/useAuth'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'
import { useAbsorbSettingsSync } from '../composables/useAbsorbSettingsSync'
import StoredCopyList from './StoredCopyList.vue'

const { t } = useI18n()
const { user: currentUser } = useAuth()
const { state, mine, loading, loadFailed, acting, load, setEnabled, purgeUser, purgeAll } = useAbsorbSettingsSync()
const { copies: myCopies, status: myCopiesStatus, busy: myCopiesBusy, load: loadMyCopies } = mine

const userToPurge = ref<AbsorbSettingsSyncUser | null>(null)
const confirmingPurgeAll = ref(false)

onMounted(() => void load())

async function handleToggle(enabled: boolean): Promise<void> {
  if (!(await setEnabled(enabled))) toast.error(t('absorbSettingsSync.toast.saveFailed'))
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
  <section class="space-y-3" aria-labelledby="fork-absorb-settings-sync" data-testid="absorb-settings-sync">
    <h3 id="fork-absorb-settings-sync" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      {{ t('absorbSettingsSync.heading') }}
    </h3>

    <p v-if="state && loadFailed" class="text-xs text-destructive" role="alert" data-testid="absorb-settings-sync-stale">
      {{ t('absorbSettingsSync.staleFailed') }}
    </p>

    <div v-if="loading" class="flex justify-center py-4">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>

    <p v-else-if="!state" class="text-sm text-destructive" role="alert">{{ t('absorbSettingsSync.loadFailed') }}</p>

    <div v-else class="divide-y divide-border rounded-lg border border-border bg-card shadow-xs">
      <div class="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div class="min-w-0">
          <p id="absorb-settings-sync-label" class="text-sm">{{ t('absorbSettingsSync.enable.title') }}</p>
          <p id="absorb-settings-sync-help" class="mt-0.5 text-xs text-muted-foreground">{{ t('absorbSettingsSync.enable.help') }}</p>
        </div>
        <ToggleSwitch
          :model-value="state.enabled"
          :disabled="acting"
          aria-labelledby="absorb-settings-sync-label"
          aria-describedby="absorb-settings-sync-help"
          data-testid="absorb-settings-sync-toggle"
          @update:model-value="handleToggle"
        />
      </div>

      <p v-if="state.users.length === 0" class="px-4 py-3.5 text-xs text-muted-foreground" data-testid="absorb-settings-sync-empty">
        {{ t('absorbSettingsSync.empty') }}
      </p>

      <template v-else>
        <template v-for="user in state.users" :key="user.userId">
          <div class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-testid="absorb-settings-sync-user">
            <div class="min-w-0">
              <p class="truncate text-sm">{{ user.name || user.username }}</p>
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
              class="shrink-0 self-start sm:self-center"
              :disabled="acting"
              data-testid="absorb-settings-sync-purge-user"
              @click="askPurgeUser(user)"
            >
              <Trash2 class="size-3.5" aria-hidden="true" />
              {{ t('absorbSettingsSync.purge') }}
            </Button>
          </div>
          <template v-if="user.userId === currentUser?.id">
            <div v-if="myCopiesStatus === 'failed'" class="flex flex-wrap items-center gap-3 px-4 py-3" role="alert">
              <p class="text-sm text-destructive">{{ t('absorbSettingsSync.mine.loadFailed') }}</p>
              <Button size="sm" variant="outline" type="button" :disabled="myCopiesBusy" @click="loadMyCopies">{{ t('common.retry') }}</Button>
            </div>
            <StoredCopyList v-else-if="myCopiesStatus === 'ready' && myCopies.length > 0" :copies="myCopies" :reload="load" class="sm:ps-4" />
          </template>
        </template>

        <div class="flex justify-end px-4 py-3">
          <Button size="sm" variant="outline" type="button" :disabled="acting" data-testid="absorb-settings-sync-purge-all" @click="askPurgeAll">
            <Trash2 class="size-3.5" aria-hidden="true" />
            {{ t('absorbSettingsSync.purgeAll') }}
          </Button>
        </div>
      </template>
    </div>

    <ConfirmDialog
      :open="userToPurge !== null"
      :title="t('absorbSettingsSync.purgeUserDialog.title')"
      :description="t('absorbSettingsSync.purgeUserDialog.description', { name: userToPurge?.name || userToPurge?.username || '' })"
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
  </section>
</template>
