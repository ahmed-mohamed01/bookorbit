<script setup lang="ts">
import { computed } from 'vue'
import { formatReadAloudDuration } from '@/features/read-aloud/lib/read-aloud'
import { useI18n } from 'vue-i18n'
import { Loader2 } from '@lucide/vue'
import type { BookDetail, EditionSyncBookState } from '@bookorbit/types'
import type { useReadAloudSyncStatus } from '@/features/book/composables/useReadAloudSyncStatus'
import SyncIssueMenu from '@/components/sync/SyncIssueMenu.vue'
import { SYNC_STATUS_TEXT_CLASS } from '@/lib/sync-issue'
import { headerStatus, setUpRoute, type EditionSyncStatusActionId } from '../lib/header-status'
import { describeNextRun } from '../lib/next-run'
import { readAlongEditions, type EditionSyncToggleKind } from '../lib/toggle-plan'

const props = withDefaults(
  defineProps<{
    book: BookDetail
    kind: EditionSyncToggleKind
    state: EditionSyncBookState | null
    /** The book's read-aloud sync, which the page measures after it opens. */
    status: ReturnType<typeof useReadAloudSyncStatus>
    checked: boolean
    acting?: boolean
    /** The viewer can set up a read-aloud on the Files tab. */
    canSetUp?: boolean
    /** Put on whichever element names the status, for the switch's aria-describedby. */
    describedById?: string
  }>(),
  { acting: false, canSetUp: false, describedById: undefined },
)
const emit = defineEmits<{ run: []; retry: []; reindex: []; setUp: [] }>()

const { t } = useI18n()

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '-'
  return formatReadAloudDuration(seconds, t)
}

function nextRunText(iso: string | null): string | null {
  if (!iso) return null
  const label = describeNextRun(iso)
  return label.day === 'later'
    ? t('editionSync.status.when.later', { date: label.date, time: label.time })
    : t(`editionSync.status.when.${label.day}`, { time: label.time })
}

const editions = computed(() => readAlongEditions(props.book.files, props.book.formatPriority))

const setUp = computed(() => setUpRoute(props.state, props.book.libraryReadOnly ?? false, props.canSetUp))

const header = computed(() => {
  const state = props.state
  const sync = props.status.sync.value
  return headerStatus(
    {
      kind: props.kind,
      checked: props.checked,
      libraryReadOnly: props.book.libraryReadOnly ?? false,
      acting: props.acting,
      setUp: setUp.value,
      index: state
        ? {
            status: state.index.status,
            stage: state.index.stage,
            progress: state.index.progress,
            queuePosition: state.index.queuePosition,
            error: state.index.error,
            alignment: state.index.alignment,
            canRunNow: state.canRunNow,
            canRetry: state.canRetry,
            startingSoon: !props.book.libraryReadOnly && (state.pinned || state.runActive),
            when: nextRunText(state.index.nextRunAt),
          }
        : null,
      readAlong: {
        sync,
        loadState: props.status.loadState.value,
        audioDuration: formatDuration(sync.audioDurationSeconds),
        overlayDuration: formatDuration(sync.overlayDurationSeconds),
        hasEpubCopy: editions.value.hasEpubCopy,
        hasAudio: editions.value.hasAudio,
      },
    },
    t,
  )
})

function handleAction(id: EditionSyncStatusActionId) {
  const action = id === 'setUpAgain' ? setUp.value : id
  if (action === 'recheck') props.status.retry()
  else if (action === 'retry') emit('retry')
  else if (action === 'run') emit('run')
  else if (action === 'reindex') emit('reindex')
  else if (action === 'dialog') emit('setUp')
}
</script>

<template>
  <div v-if="header" class="flex min-w-0 items-center gap-1.5" data-testid="edition-sync-header-status">
    <Loader2 v-if="header.spinner" class="size-3 shrink-0 animate-spin" :class="SYNC_STATUS_TEXT_CLASS[header.tone]" aria-hidden="true" />
    <span
      :id="describedById"
      class="min-w-0 truncate text-xs font-semibold whitespace-nowrap"
      :class="SYNC_STATUS_TEXT_CLASS[header.tone]"
      :title="header.text"
      data-testid="edition-sync-header-text"
    >
      {{ header.text }}
    </span>
    <SyncIssueMenu
      v-if="header.issue"
      :tone="header.issue.tone"
      :icon="header.issue.icon"
      :title="header.issue.title"
      :detail="header.issue.detail"
      :actions="header.issue.actions"
      :busy="acting"
      @action="handleAction"
    />
  </div>
</template>
