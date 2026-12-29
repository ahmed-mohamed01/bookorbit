<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { AlertCircle, CircleCheck, Eraser, Loader2, Play, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { stageLabelKey } from '@/features/read-aloud/lib/read-aloud'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { formatBytes } from '@/lib/formatting'
import { clampPercent } from '@/lib/sync-issue'
import { formatDate, formatNumber, formatPercent, formatRelativeFromNow } from '@/i18n/formatters'
import { injectEditionSyncAdmin } from '../composables/useEditionSyncAdmin'
import { describeNextRun } from '../lib/next-run'
import EditionSyncBookCover from './EditionSyncBookCover.vue'

const { t } = useI18n()
const { status, settings, loading, acting, error, runActive, runNow, stop, clearUnused } = injectEditionSyncAdmin()

const worker = computed(() => status.value?.worker ?? null)
const workerOk = computed(() => worker.value?.state === 'ok')
const serverOn = computed(() => settings.value?.enabled ?? status.value?.schedule.enabled ?? false)
const current = computed(() => status.value?.run.current ?? null)
const currentPercent = computed(() => clampPercent(current.value?.progress ?? null) ?? 0)

const workerText = computed(() => {
  if (!worker.value) return ''
  if (worker.value.state !== 'ok') return t(`editionSync.indexing.worker.${worker.value.state}`)
  return worker.value.version ? t('editionSync.indexing.worker.online', { version: worker.value.version }) : t('editionSync.indexing.worker.ok')
})

function whenText(iso: string): string {
  const label = describeNextRun(iso)
  return t(`editionSync.status.when.${label.day}`, { time: label.time, date: label.date })
}

const nextRunText = computed(() => {
  const iso = status.value?.schedule.nextRunAt
  return iso ? whenText(iso) : null
})

const runningMeta = computed(() => {
  if (!current.value) return ''
  const stage = t(stageLabelKey(current.value.stage))
  const startedAt = status.value?.run.startedAt
  if (!startedAt) return stage
  return t('editionSync.indexing.running', { stage, time: formatDate(new Date(startedAt), { hour: '2-digit', minute: '2-digit' }) })
})

type BodyState = 'serverOff' | 'running' | 'active' | 'paused' | 'idle'

const bodyState = computed<BodyState>(() => {
  if (!serverOn.value) return 'serverOff'
  if (current.value) return 'running'
  if (runActive.value) return 'active'
  if (!workerOk.value) return 'paused'
  return 'idle'
})

const queueText = computed(() => {
  const backlog = status.value?.backlogEstimate
  if (!backlog) return '-'
  if (backlog.hoursAtRecentRate === null || backlog.books === 0) return t('editionSync.indexing.summary.queueBooks', { count: backlog.books })
  return t('editionSync.indexing.summary.queueBooksHours', {
    count: backlog.books,
    hours: formatNumber(backlog.hoursAtRecentRate, { maximumFractionDigits: 1 }),
  })
})

const lastRunText = computed(() => {
  const last = status.value?.lastRun
  if (!last) return t('editionSync.indexing.summary.noRun')
  const when = formatRelativeFromNow(new Date(last.endedAt))
  if (last.stopReason === 'stopped' || last.stopReason === 'worker_unavailable' || last.stopReason === 'error') {
    return t('editionSync.indexing.summary.lastRunOutcome', { when, outcome: t(`editionSync.indexing.summary.outcome.${last.stopReason}`) })
  }
  return t('editionSync.indexing.summary.lastRunCounts', {
    when,
    indexed: formatNumber(last.booksIndexed),
    failed: formatNumber(last.booksFailed),
  })
})

const summary = computed(() => [
  { key: 'queue', label: t('editionSync.indexing.summary.queue'), value: queueText.value },
  { key: 'nextRun', label: t('editionSync.indexing.summary.nextRun'), value: nextRunText.value ?? t('editionSync.indexing.summary.notScheduled') },
  { key: 'lastRun', label: t('editionSync.indexing.summary.lastRun'), value: lastRunText.value },
])

const unusedCount = computed(() => status.value?.counts.unusedIndexes ?? 0)
const clearConfirmOpen = ref(false)

function openClearConfirm() {
  clearConfirmOpen.value = true
}

function cancelClear() {
  clearConfirmOpen.value = false
}

async function confirmClear() {
  const result = await clearUnused()
  clearConfirmOpen.value = false
  if (result) toast.success(t('editionSync.admin.toast.cleared', { count: result.deleted, size: formatBytes(result.freedBytes) }))
  else toast.error(t('editionSync.admin.toast.clearFailed'), { description: error.value ?? undefined })
}

async function handleRun() {
  if (!(await runNow())) toast.error(t('editionSync.admin.toast.runFailed'), { description: error.value ?? undefined })
}

async function handleStop() {
  if (!(await stop())) toast.error(t('editionSync.admin.toast.stopFailed'), { description: error.value ?? undefined })
}
</script>

<template>
  <section
    class="@container overflow-clip rounded-lg border border-border bg-card shadow-xs"
    aria-labelledby="edition-sync-indexing-heading"
    data-testid="edition-sync-indexing"
  >
    <SettingsStrip class="border-t-0" title-id="edition-sync-indexing-heading" :title="t('editionSync.indexing.heading')">
      <p v-if="worker" class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="edition-sync-indexing-worker">
        <CircleCheck v-if="workerOk" class="size-3.5 shrink-0 text-success" aria-hidden="true" />
        <AlertCircle v-else class="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span class="truncate">{{ workerText }}</span>
      </p>
    </SettingsStrip>

    <div v-if="loading && !status" class="flex justify-center py-8">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>

    <div v-else-if="!status" class="px-4 py-4 md:px-6" role="alert">
      <p class="text-sm text-destructive">{{ t('editionSync.admin.loadFailed') }}</p>
      <p v-if="error" class="mt-0.5 text-xs text-muted-foreground">{{ error }}</p>
    </div>

    <template v-else>
      <div class="space-y-4 px-4 py-4 md:px-6">
        <div v-if="bodyState === 'running' && current" class="flex items-center gap-3" role="status" data-testid="edition-sync-indexing-current">
          <EditionSyncBookCover :book-id="current.bookId" size="md" />
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex items-baseline justify-between gap-3">
              <p class="truncate text-sm" :title="current.title">{{ current.title }}</p>
              <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ formatPercent(currentPercent / 100) }}</span>
            </div>
            <div
              class="h-1 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              :aria-valuenow="currentPercent"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-label="current.title"
            >
              <div class="h-full rounded-full bg-primary transition-[width]" :style="{ width: `${currentPercent}%` }" />
            </div>
            <p class="truncate text-xs text-muted-foreground">{{ runningMeta }}</p>
          </div>
        </div>
        <p
          v-else-if="bodyState === 'paused' && worker"
          class="flex items-start gap-1.5 text-xs text-muted-foreground"
          data-testid="edition-sync-indexing-body"
        >
          <AlertCircle class="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
          {{ t(`editionSync.indexing.paused.${worker.state}`) }}
        </p>
        <p v-else-if="bodyState !== 'idle'" class="text-xs text-muted-foreground" data-testid="edition-sync-indexing-body">
          {{ t(`editionSync.indexing.${bodyState}`) }}
        </p>

        <div class="flex flex-col gap-4 @min-[40rem]:flex-row @min-[40rem]:items-start @min-[40rem]:justify-between">
          <dl class="flex min-w-0 flex-wrap gap-x-10 gap-y-3">
            <div v-for="entry in summary" :key="entry.key" class="min-w-0" :data-summary="entry.key">
              <dt class="text-xs text-muted-foreground">{{ entry.label }}</dt>
              <dd class="mt-0.5 text-sm font-medium">{{ entry.value }}</dd>
            </div>
          </dl>
          <Button
            v-if="runActive"
            variant="outline"
            size="sm"
            type="button"
            class="shrink-0 self-start"
            :disabled="acting"
            data-testid="edition-sync-indexing-stop"
            @click="handleStop"
          >
            <Square class="size-3.5" aria-hidden="true" />
            {{ t('editionSync.indexing.stop') }}
          </Button>
          <Button
            v-else
            size="sm"
            type="button"
            class="shrink-0 self-start"
            :disabled="acting || !workerOk || !serverOn"
            data-testid="edition-sync-indexing-run"
            @click="handleRun"
          >
            <Play class="size-3.5" aria-hidden="true" />
            {{ t('editionSync.indexing.run') }}
          </Button>
        </div>
      </div>

      <div class="flex items-center justify-between gap-3 border-t border-border py-2 ps-4 pe-2 md:ps-6 md:pe-3">
        <p class="min-w-0 text-xs text-muted-foreground" data-testid="edition-sync-admin-unused">
          {{ t('editionSync.admin.unused.summary', { count: unusedCount, size: formatBytes(status.counts.unusedBytes) }) }}
        </p>
        <Button variant="ghost" size="sm" type="button" class="shrink-0" :disabled="acting || unusedCount === 0" @click="openClearConfirm">
          <Eraser class="size-3.5" aria-hidden="true" />
          {{ t('editionSync.admin.unused.clear') }}
        </Button>
      </div>
    </template>

    <ConfirmDialog
      :open="clearConfirmOpen"
      :title="t('editionSync.admin.unused.dialog.title')"
      :description="t('editionSync.admin.unused.dialog.description')"
      :confirm-label="t('editionSync.admin.unused.clear')"
      :busy="acting"
      @confirm="confirmClear"
      @cancel="cancelClear"
    />
  </section>
</template>
