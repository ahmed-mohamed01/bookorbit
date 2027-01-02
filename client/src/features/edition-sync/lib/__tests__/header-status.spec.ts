import { describe, expect, it } from 'vitest'
import { editionSyncState, fakeT as t, readAloudSync } from '@/features/book/lib/__tests__/sync-fixtures'
import { headerStatus, indexStatus, setUpRoute, type HeaderStatusInput, type IndexStatusView, type ReadAlongStatusView } from '../header-status'

const H = 'editionSync.header.'
const S = 'editionSync.status.'
const R = 'book.detail.details.readAloudSync.'

function view(overrides: Partial<IndexStatusView> = {}): IndexStatusView {
  return {
    status: 'ready',
    stage: null,
    progress: null,
    queuePosition: null,
    error: null,
    canRunNow: true,
    canRetry: true,
    startingSoon: false,
    when: null,
    ...overrides,
  }
}

function readAlong(sync: Parameters<typeof readAloudSync>[0] = {}, hasEpubCopy = false, hasAudio = true): ReadAlongStatusView {
  return { sync: readAloudSync(sync), audioDuration: '8h 48m', overlayDuration: '8h 41m', hasEpubCopy, hasAudio }
}

describe('indexStatus', () => {
  it('reads off and synced as plain text', () => {
    expect(indexStatus(view({ status: 'off' }), false, t)).toEqual({ text: `${H}off`, tone: 'muted', spinner: false, issue: null })
    expect(indexStatus(view(), false, t)).toEqual({ text: `${H}synced`, tone: 'success', spinner: false, issue: null })
  })

  it('spins with the stage and percent while running, and the stage alone without a percent', () => {
    const running = indexStatus(view({ status: 'running', stage: 'aligning', progress: 42.4 }), false, t)
    expect(running.spinner).toBe(true)
    expect(running.tone).toBe('info')
    expect(running.issue).toBeNull()
    expect(running.text).toMatch(/^editionSync\.header\.running\{"stage":"book\.detail\.files\.readAloud\.stages\.aligning","percent":"42\s?%"\}$/)
    expect(indexStatus(view({ status: 'running', stage: 'aligning', progress: null }), false, t).text).toBe(
      'book.detail.files.readAloud.stages.aligning',
    )
  })

  it('says when a queued book runs and offers Run now behind a clock', () => {
    const queued = indexStatus(view({ status: 'queued', when: 'tonight 02:00', queuePosition: 3 }), false, t)
    expect(queued.text).toBe(`${S}queuedAt{"position":3} · tonight 02:00`)
    expect(queued.issue).toEqual({
      tone: 'info',
      icon: 'clock',
      title: queued.text,
      detail: `${H}detail.queued{"when":"tonight 02:00"}`,
      actions: [{ id: 'run', label: `${S}runNow`, disabled: false }],
    })
    expect(indexStatus(view({ status: 'none' }), true, t).issue?.actions[0]?.disabled).toBe(true)
  })

  it('drops the clock when the run is already starting or cannot start', () => {
    const soon = indexStatus(view({ status: 'queued', startingSoon: true }), false, t)
    expect(soon.text).toBe(`${S}queued · ${S}startingSoon`)
    expect(soon.issue).toBeNull()
    expect(indexStatus(view({ status: 'queued', canRunNow: false }), false, t).issue).toBeNull()
  })

  it('marks a stale index out of date with its explanation and Run now', () => {
    const stale = indexStatus(view({ status: 'stale', when: 'tonight 02:00' }), false, t)
    expect(stale.text).toBe(`${H}outOfDate`)
    expect(stale.issue).toMatchObject({ tone: 'warning', icon: 'clock', detail: `${H}detail.staleAt{"when":"tonight 02:00"}` })
    expect(stale.issue?.actions.map((a) => a.id)).toEqual(['run'])
    expect(indexStatus(view({ status: 'stale', startingSoon: true }), false, t).issue).toMatchObject({ detail: `${H}detail.staleSoon`, actions: [] })
  })

  it('shows a failure with the worker error and Retry indexing', () => {
    const failed = indexStatus(view({ status: 'failed', error: 'No audio stream found in chapter 12.' }), false, t)
    expect(failed.text).toBe(`${H}cantIndex`)
    expect(failed.tone).toBe('destructive')
    expect(failed.issue).toEqual({
      tone: 'destructive',
      icon: 'alert',
      title: `${H}cantIndex`,
      detail: 'No audio stream found in chapter 12.',
      actions: [{ id: 'retry', label: `${H}action.retry`, disabled: false }],
    })
    expect(indexStatus(view({ status: 'failed', canRetry: false }), false, t).issue).toMatchObject({ detail: `${H}detail.failed`, actions: [] })
  })
})

describe('read-along status', () => {
  function readAlongStatus(readAlong: ReadAlongStatusView, checked: boolean, translate: typeof t) {
    return headerStatus({ kind: 'readAlong', checked, libraryReadOnly: false, index: null, readAlong, setUp: null, acting: false }, translate)!
  }

  it('reads the mode and an enabled pair as plain text', () => {
    expect(readAlongStatus(readAlong(), false, t).text).toBe(`${H}off`)
    expect(readAlongStatus(readAlong({ state: 'disabled', mode: 'disabled' }), true, t).text).toBe(`${H}off`)
    expect(readAlongStatus(readAlong(), true, t)).toEqual({ text: `${H}synced`, tone: 'success', spinner: false, issue: null })
  })

  it('names a mismatch shortly and explains it with both durations', () => {
    const status = readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: 'duration_mismatch' }), true, t)
    expect(status.text).toBe(`${H}reason.durationMismatch`)
    expect(status.issue).toEqual({
      tone: 'warning',
      icon: 'alert',
      title: `${H}reason.durationMismatch`,
      detail: `${R}reason.durationMismatch{"audio":"8h 48m","overlay":"8h 41m"}`,
      actions: [],
    })
    expect(readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: 'no_audio_files' }), true, t).text).toBe(`${H}reason.noAudioFiles`)
  })

  it('reads a missing reason as generic unavailable text, not a missing duration', () => {
    const status = readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: null }), true, t)
    expect(status.text).toBe(`${H}reason.unavailable`)
    expect(status.issue?.detail).toBe(`${H}detail.readAloudUnavailable`)
    const missing = readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: 'missing_duration' }), true, t)
    expect(missing.text).toBe(`${H}reason.missingDuration`)
    expect(missing.issue?.detail).toBe(`${R}reason.missing_duration`)
  })

  it('keeps EPUB only for a missing reason when an EPUB copy still syncs', () => {
    const status = readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: null }, true), true, t)
    expect(status.text).toBe(`${H}epubOnly`)
    expect(status.issue?.detail).toBe(`${R}epubCopiesDescription ${H}detail.readAloudUnavailable`)
  })

  it('reads EPUB only when the copies still sync without the audio half', () => {
    const copies = readAlong({ state: 'unavailable', unavailableReason: 'duration_mismatch' }, true)
    const status = readAlongStatus(copies, true, t)
    expect(status.text).toBe(`${H}epubOnly`)
    expect(status.issue?.detail).toBe(`${R}epubCopiesDescription ${R}reason.durationMismatch{"audio":"8h 48m","overlay":"8h 41m"}`)
    expect(readAlongStatus(readAlong({ state: 'unavailable', unavailableReason: 'no_media_overlay_epub' }, true), true, t).text).toBe(
      `${H}reason.noMediaOverlayEpub`,
    )
  })

  it('reads EPUB copies only as plain synced text when there is no audio to sync', () => {
    const copies = readAlong({ state: 'unavailable', unavailableReason: 'no_audio_files' }, true, false)
    expect(readAlongStatus(copies, true, t)).toEqual({ text: `${R}state.epubCopiesOnly`, tone: 'success', spinner: false, issue: null })
  })
})

describe('headerStatus', () => {
  function input(overrides: Partial<HeaderStatusInput> = {}): HeaderStatusInput {
    return { kind: 'index', checked: true, libraryReadOnly: false, index: view(), readAlong: readAlong(), setUp: null, acting: false, ...overrides }
  }
  const plainPair = { state: 'unavailable', unavailableReason: 'no_media_overlay_epub', source: null } as const
  const outdated = { state: 'unavailable', unavailableReason: 'source_changed', source: 'alignment' } as const

  it('follows the toggle kind and the switch', () => {
    expect(headerStatus(input({ kind: 'none' }), t)).toBeNull()
    expect(headerStatus(input({ index: null }), t)).toBeNull()
    expect(headerStatus(input(), t)?.text).toBe(`${H}synced`)
    expect(headerStatus(input({ checked: false }), t)?.text).toBe(`${H}off`)
    expect(headerStatus(input({ kind: 'readAlong' }), t)?.text).toBe(`${H}synced`)
    expect(headerStatus(input({ kind: 'alignment', index: null }), t)?.text).toBe(`${H}synced`)
  })

  it('says a ready index is being set up, not that it syncs, until its timings are saved', () => {
    const status = headerStatus(input({ readAlong: readAlong(plainPair) }), t)
    expect(status).toMatchObject({ text: `${H}settingUp`, tone: 'info', issue: { icon: 'clock', detail: `${H}detail.settingUp`, actions: [] } })
  })

  it('says the editions are not linked once the server gave up, without promising that setting up again helps', () => {
    const at = (overrides: Partial<HeaderStatusInput>, alignment: IndexStatusView['alignment'] = 'failed') =>
      headerStatus(input({ index: view({ alignment }), readAlong: readAlong(plainPair), ...overrides }), t)
    expect(at({ setUp: 'reindex' })).toMatchObject({
      text: `${H}notLinked`,
      tone: 'warning',
      issue: { icon: 'alert', detail: `${H}detail.notLinkedRetry`, actions: [{ id: 'setUpAgain' }] },
    })
    for (const setUp of ['dialog', null] as const) {
      expect(at({ setUp })?.issue).toMatchObject({ detail: `${H}detail.notLinked`, actions: [] })
    }
    expect(at({}, 'pending')?.text).toBe(`${H}settingUp`)
    expect(at({ readAlong: readAlong({ source: 'alignment' }) })?.text).toBe(`${H}synced`)
  })

  it('claims nothing for a ready index while the sync check runs or has failed', () => {
    const at = (loadState: 'loading' | 'failed') => headerStatus(input({ readAlong: { ...readAlong(plainPair), loadState } }), t)
    expect(at('loading')?.text).toBe(`${R}checking`)
    expect(at('failed')?.issue?.actions.map((a) => a.id)).toEqual(['recheck'])
  })

  it.each(['queued', 'none', 'failed', 'stale'] as const)('reads synced over a %s index when saved timings already sync the book', (status) => {
    const synced = readAlong({ source: 'alignment' })
    expect(headerStatus(input({ index: view({ status }), readAlong: synced }), t)?.text).toBe(`${H}synced`)
  })

  it('keeps showing the run while it re-indexes a book that syncs', () => {
    const running = view({ status: 'running', stage: 'aligning', progress: 10 })
    expect(headerStatus(input({ index: running, readAlong: readAlong({ source: 'alignment' }) }), t)?.spinner).toBe(true)
  })

  it('offers to set changed files up again, only to someone who can', () => {
    for (const kind of ['index', 'alignment'] as const) {
      const status = headerStatus(input({ kind, readAlong: readAlong(outdated), setUp: 'dialog' }), t)
      expect(status).toMatchObject({ text: `${H}reason.sourceChanged`, tone: 'warning', issue: { detail: `${R}reason.source_changed` } })
      expect(status?.issue?.actions).toEqual([{ id: 'setUpAgain', label: `${R}setUpAgain`, disabled: false }])
      expect(headerStatus(input({ kind, readAlong: readAlong(outdated) }), t)?.issue?.actions).toEqual([])
    }
  })

  it('never says the EPUB copies sync when it is the saved timings that are outdated', () => {
    expect(headerStatus(input({ kind: 'alignment', readAlong: readAlong(outdated, true) }), t)?.text).toBe(`${H}reason.sourceChanged`)
  })

  it('keeps when a stale index runs again beside Set up again', () => {
    const stale = view({ status: 'stale', when: 'tonight 02:00' })
    const status = headerStatus(input({ index: stale, readAlong: readAlong(outdated), setUp: 'run' }), t)
    expect(status?.issue).toMatchObject({ detail: `${H}detail.staleAt{"when":"tonight 02:00"}`, actions: [{ id: 'setUpAgain' }] })
  })

  it('says a read-only library has no index unless saved timings already link the book', () => {
    const none = view({ status: 'none', canRunNow: false })
    expect(headerStatus(input({ libraryReadOnly: true, index: none, readAlong: readAlong(plainPair) }), t)?.text).toBe('library.readOnly.reason')
    expect(headerStatus(input({ libraryReadOnly: true, index: none, readAlong: readAlong(outdated) }), t)?.text).toBe(`${H}reason.sourceChanged`)
  })
})

describe('setUpRoute', () => {
  const allowed = { canReindex: false, canRunNow: false, canRetry: false }

  it('indexes again through edition sync where it can', () => {
    expect(setUpRoute(editionSyncState({}, { ...allowed, canReindex: true }), false, true)).toBe('reindex')
    expect(setUpRoute(editionSyncState({}, { ...allowed, canRunNow: true }), false, true)).toBe('run')
    expect(setUpRoute(editionSyncState({}, { ...allowed, canRetry: true }), false, true)).toBe('retry')
  })

  it('falls back to the Files tab dialog for a read-only library or without edition sync', () => {
    expect(setUpRoute(editionSyncState({}, { canReindex: true }), true, true)).toBe('dialog')
    expect(setUpRoute(null, false, true)).toBe('dialog')
    expect(setUpRoute(null, false, false)).toBeNull()
  })
})
