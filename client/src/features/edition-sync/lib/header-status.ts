import type {
  EditionSyncAlignmentStatus,
  EditionSyncBookState,
  EditionSyncIndexStatus,
  ReadAloudProgressSync,
  ReadAloudWorkerStage,
} from '@bookorbit/types'
import { clampPercent, syncIssue, syncStatus, type SyncIssueAction, type SyncStatus, type Translate } from '@/lib/sync-issue'
import { stageLabelKey } from '@/features/read-aloud/lib/read-aloud'
import { formatPercent } from '@/i18n/formatters'
import type { EditionSyncToggleKind } from './toggle-plan'

/**
 * The Editions card header's one-line sync status, left of its switch: plain text while things are normal,
 * an icon with a dropdown when there is a problem or a run that can start now. Also words the settings books list.
 */

export type EditionSyncStatusActionId = 'run' | 'retry' | 'recheck' | 'setUpAgain'
type HeaderStatus = SyncStatus<EditionSyncStatusActionId>
type HeaderAction = SyncIssueAction<EditionSyncStatusActionId>

/** One book's timing index as the status needs it, from the book page's state or a books list row. */
export interface IndexStatusView {
  status: EditionSyncIndexStatus | 'off'
  stage: ReadAloudWorkerStage | null
  progress: number | null
  queuePosition: number | null
  error: string | null
  /** Whether a ready index's timings reached position sync; absent from older servers and the settings list. */
  alignment?: EditionSyncAlignmentStatus
  canRunNow: boolean
  canRetry: boolean
  /** A run is already starting for it: pinned or picked up by the active run. */
  startingSoon: boolean
  /** When the next scheduled run starts, already worded, such as "tonight 02:00". */
  when: string | null
}

export interface ReadAlongStatusView {
  sync: ReadAloudProgressSync
  /** The book page measures the durations after it opens; until then `sync` is only a placeholder. */
  loadState?: 'loading' | 'failed' | null
  /** Formatted durations for the mismatch copy. */
  audioDuration: string
  overlayDuration: string
  /** A second EPUB beside the read-along, which upstream keeps in step through the narration. */
  hasEpubCopy: boolean
  hasAudio: boolean
}

export interface HeaderStatusInput {
  kind: EditionSyncToggleKind
  checked: boolean
  libraryReadOnly: boolean
  index: IndexStatusView | null
  readAlong: ReadAlongStatusView
  /** How this user can match changed files again, or null when they cannot. */
  setUp: SetUpRoute | null
  /** A run-now or retry request is in flight. */
  acting: boolean
}

/** `reindex`, `run` and `retry` go through edition sync; `dialog` opens upstream's own set-up on the Files tab. */
export type SetUpRoute = 'reindex' | 'run' | 'retry' | 'dialog'

export function setUpRoute(state: EditionSyncBookState | null, libraryReadOnly: boolean, canUseDialog: boolean): SetUpRoute | null {
  if (state && !libraryReadOnly) {
    if (state.canReindex) return 'reindex'
    if (state.canRunNow) return 'run'
    if (state.canRetry) return 'retry'
  }
  return canUseDialog ? 'dialog' : null
}

const STATUS = 'editionSync.status.'
const HEADER = 'editionSync.header.'
const READ_ALOUD_SYNC = 'book.detail.details.readAloudSync.'

const SHORT_REASON_KEY: Record<NonNullable<ReadAloudProgressSync['unavailableReason']>, string> = {
  duration_mismatch: 'reason.durationMismatch',
  missing_duration: 'reason.missingDuration',
  no_audio_files: 'reason.noAudioFiles',
  no_media_overlay_epub: 'reason.noMediaOverlayEpub',
  source_changed: 'reason.sourceChanged',
}

function present(...actions: (HeaderAction | null)[]): HeaderAction[] {
  return actions.filter((a): a is HeaderAction => a !== null)
}

function runNowAction(view: IndexStatusView, acting: boolean, t: Translate): HeaderAction | null {
  return view.canRunNow && !view.startingSoon ? { id: 'run', label: t(`${STATUS}runNow`), disabled: acting } : null
}

function retryAction(view: IndexStatusView, acting: boolean, t: Translate): HeaderAction | null {
  return view.canRetry ? { id: 'retry', label: t(`${HEADER}action.retry`), disabled: acting } : null
}

function runningText(stage: ReadAloudWorkerStage | null, progress: number | null, t: Translate): string {
  const label = t(stageLabelKey(stage))
  const percent = clampPercent(progress)
  return percent === null ? label : t(`${HEADER}running`, { stage: label, percent: formatPercent(percent / 100) })
}

function queuedText(view: IndexStatusView, t: Translate): string {
  const head = view.queuePosition === null ? t(`${STATUS}queued`) : t(`${STATUS}queuedAt`, { position: view.queuePosition })
  const tail = view.startingSoon ? t(`${STATUS}startingSoon`) : view.when
  return tail ? `${head} · ${tail}` : head
}

function queuedDetail(view: IndexStatusView, t: Translate): string {
  if (view.startingSoon) return t(`${HEADER}detail.queuedSoon`)
  return view.when ? t(`${HEADER}detail.queued`, { when: view.when }) : t(`${HEADER}detail.waiting`)
}

function staleDetail(view: IndexStatusView, t: Translate): string {
  if (view.startingSoon) return t(`${HEADER}detail.staleSoon`)
  return view.when ? t(`${HEADER}detail.staleAt`, { when: view.when }) : t(`${HEADER}detail.stale`)
}

/** The timing index's status for a book with an EPUB and audio and no read-along. */
export function indexStatus(view: IndexStatusView, acting: boolean, t: Translate): HeaderStatus {
  switch (view.status) {
    case 'off':
      return syncStatus(t(`${HEADER}off`), 'muted')
    case 'ready':
      return syncStatus(t(`${HEADER}synced`), 'success')
    case 'running':
      return syncStatus(runningText(view.stage, view.progress, t), 'info', null, true)
    case 'queued':
    case 'none': {
      const text = queuedText(view, t)
      const runNow = runNowAction(view, acting, t)
      if (!runNow) return syncStatus(text, 'info')
      return syncStatus(text, 'info', syncIssue({ tone: 'info', icon: 'clock', title: text, detail: queuedDetail(view, t), actions: [runNow] }))
    }
    case 'stale': {
      const text = t(`${HEADER}outOfDate`)
      return syncStatus(
        text,
        'warning',
        syncIssue({
          tone: 'warning',
          icon: 'clock',
          title: text,
          detail: staleDetail(view, t),
          actions: present(runNowAction(view, acting, t)),
        }),
      )
    }
    case 'failed': {
      const text = t(`${HEADER}cantIndex`)
      return syncStatus(
        text,
        'destructive',
        syncIssue({
          tone: 'destructive',
          icon: 'alert',
          title: text,
          detail: view.error || t(`${HEADER}detail.failed`),
          actions: present(retryAction(view, acting, t)),
        }),
      )
    }
  }
}

function setUpAgainAction(route: SetUpRoute | null, acting: boolean, t: Translate): HeaderAction | null {
  return route ? { id: 'setUpAgain', label: t(`${READ_ALOUD_SYNC}setUpAgain`), disabled: acting } : null
}

function readAloudReasonText(view: ReadAlongStatusView, t: Translate): string {
  const reason = view.sync.unavailableReason
  if (!reason) return t(`${HEADER}detail.readAloudUnavailable`)
  if (reason === 'duration_mismatch') {
    return t(`${READ_ALOUD_SYNC}reason.durationMismatch`, { audio: view.audioDuration, overlay: view.overlayDuration })
  }
  return t(`${READ_ALOUD_SYNC}reason.${reason}`)
}

/** Upstream's "EPUB copies only": the audiobook half is unavailable, but the EPUB copies still sync. */
function syncsEpubCopiesOnly(view: ReadAlongStatusView): boolean {
  return (
    view.sync.state === 'unavailable' &&
    view.sync.unavailableReason !== 'no_media_overlay_epub' &&
    view.sync.source !== 'alignment' &&
    view.hasEpubCopy
  )
}

/** What upstream's read-aloud sync says, from a read-along EPUB or from saved timings. */
function readAlongStatus({ readAlong: view, checked, setUp, acting }: HeaderStatusInput, t: Translate): HeaderStatus {
  if (!checked || view.sync.state === 'disabled') return syncStatus(t(`${HEADER}off`), 'muted')
  if (view.loadState === 'loading') return syncStatus(t(`${READ_ALOUD_SYNC}checking`), 'muted', null, true)
  if (view.loadState === 'failed') {
    const text = t(`${READ_ALOUD_SYNC}loadFailedShort`)
    return syncStatus(
      text,
      'warning',
      syncIssue({
        tone: 'warning',
        icon: 'alert',
        title: text,
        detail: t(`${READ_ALOUD_SYNC}loadFailed`),
        actions: [{ id: 'recheck', label: t(`${HEADER}action.retry`) }],
      }),
    )
  }
  if (view.sync.state === 'enabled') return syncStatus(t(`${HEADER}synced`), 'success')
  // Without audio the EPUB copies are all there is to sync, so copies-only is the normal synced state.
  if (syncsEpubCopiesOnly(view) && !view.hasAudio) return syncStatus(t(`${READ_ALOUD_SYNC}state.epubCopiesOnly`), 'success')
  const reason = readAloudReasonText(view, t)
  if (syncsEpubCopiesOnly(view)) {
    const text = t(`${HEADER}epubOnly`)
    return syncStatus(
      text,
      'warning',
      syncIssue({
        tone: 'warning',
        icon: 'alert',
        title: text,
        detail: `${t(`${READ_ALOUD_SYNC}epubCopiesDescription`)} ${reason}`,
      }),
    )
  }
  const text = t(HEADER + (view.sync.unavailableReason ? SHORT_REASON_KEY[view.sync.unavailableReason] : 'reason.unavailable'))
  const actions = view.sync.unavailableReason === 'source_changed' ? present(setUpAgainAction(setUp, acting, t)) : []
  return syncStatus(text, 'warning', syncIssue({ tone: 'warning', icon: 'alert', title: text, detail: reason, actions }))
}

/** Indexed, but the server gave up on saving its timings. Indexing again can end the same way, so the text promises nothing. */
function notLinkedStatus({ setUp, acting }: HeaderStatusInput, t: Translate): HeaderStatus {
  const text = t(`${HEADER}notLinked`)
  const again = setUp === 'reindex' ? setUpAgainAction(setUp, acting, t) : null
  const detail = t(again ? `${HEADER}detail.notLinkedRetry` : `${HEADER}detail.notLinked`)
  return syncStatus(text, 'warning', syncIssue({ tone: 'warning', icon: 'alert', title: text, detail, actions: present(again) }))
}

/** No saved timings link the book, and nothing else is wrong with it. */
export function lacksTimings(sync: ReadAloudProgressSync): boolean {
  return sync.state !== 'enabled' && sync.source !== 'alignment' && (!sync.unavailableReason || sync.unavailableReason === 'no_media_overlay_epub')
}

/** Edition sync's status: its index while that is moving or broken, and the read-aloud sync once it is ready or already works. */
function editionSyncStatus(input: HeaderStatusInput, index: IndexStatusView, t: Translate): HeaderStatus {
  const { sync, loadState } = input.readAlong
  if (!input.checked) return indexStatus({ ...index, status: 'off' }, input.acting, t)
  const known = !loadState
  if (index.status === 'running') return indexStatus(index, input.acting, t)
  if (known && sync.state === 'enabled') return readAlongStatus(input, t)
  if (index.status === 'ready') {
    if (!known || !lacksTimings(sync)) return readAlongStatus(input, t)
    if (index.alignment === 'failed') return notLinkedStatus(input, t)
    const text = t(`${HEADER}settingUp`)
    return syncStatus(text, 'info', syncIssue({ tone: 'info', icon: 'clock', title: text, detail: t(`${HEADER}detail.settingUp`) }))
  }
  if (input.libraryReadOnly && index.status === 'none') {
    return sync.source === 'alignment' ? readAlongStatus(input, t) : syncStatus(t('library.readOnly.reason'), 'muted')
  }
  const status = indexStatus(index, input.acting, t)
  if (index.status !== 'stale' || index.startingSoon || !known || sync.unavailableReason !== 'source_changed' || !status.issue) return status
  return { ...status, issue: { ...status.issue, actions: present(setUpAgainAction(input.setUp, input.acting, t)) } }
}

export function headerStatus(input: HeaderStatusInput, t: Translate): HeaderStatus | null {
  if (input.kind === 'readAlong' || input.kind === 'alignment') return readAlongStatus(input, t)
  if (input.kind !== 'index' || !input.index) return null
  return editionSyncStatus(input, input.index, t)
}
