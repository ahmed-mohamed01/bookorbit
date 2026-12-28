import { computed, reactive, ref, watch, type Ref } from 'vue'
import type { AudiobookshelfPathMapping, AudiobookshelfSettings, UpsertAudiobookshelfSettingsPayload } from '@bookorbit/types'

/** Everything the page edits, under one save bar. The token is write-only, so its saved value reads as empty. */
export interface AudiobookshelfDraft {
  serverUrl: string
  apiToken: string
  enabled: boolean
  syncStatus: boolean
  syncPosition: boolean
  pushPosition: boolean
  syncSessions: boolean
  excludedLibraryIds: string[]
  pathMappings: AudiobookshelfPathMapping[]
}

type DraftKey = keyof AudiobookshelfDraft

function toDraft(settings: AudiobookshelfSettings | null): AudiobookshelfDraft {
  return {
    serverUrl: settings?.serverUrl ?? '',
    apiToken: '',
    enabled: settings?.enabled ?? true,
    syncStatus: settings?.syncStatus ?? true,
    syncPosition: settings?.syncPosition ?? true,
    pushPosition: settings?.pushPosition ?? false,
    syncSessions: settings?.syncSessions ?? true,
    excludedLibraryIds: [...(settings?.excludedLibraryIds ?? [])],
    pathMappings: (settings?.pathMappings ?? []).map(({ absPrefix, localPrefix }) => ({ absPrefix, localPrefix })),
  }
}

function rowKey({ absPrefix, localPrefix }: AudiobookshelfPathMapping): string {
  return JSON.stringify([absPrefix.trim(), localPrefix.trim()])
}

/** The value as it would be saved: a half-filled folder row or a stray space is not a change. */
function savedForm(key: DraftKey, value: AudiobookshelfDraft[DraftKey]): unknown {
  if (key === 'excludedLibraryIds') return [...(value as string[])].sort()
  if (key === 'pathMappings') {
    return (value as AudiobookshelfPathMapping[])
      .map((mapping) => ({ absPrefix: mapping.absPrefix.trim(), localPrefix: mapping.localPrefix.trim() }))
      .filter((mapping) => mapping.absPrefix && mapping.localPrefix)
  }
  return typeof value === 'string' ? value.trim() : value
}

export function useAudiobookshelfDraft(settings: Ref<AudiobookshelfSettings | null>) {
  const saved = ref(toDraft(settings.value))
  const draft = reactive(toDraft(settings.value))
  const keys = Object.keys(saved.value) as DraftKey[]

  const changedKeys = computed(() =>
    keys.filter((key) => JSON.stringify(savedForm(key, draft[key])) !== JSON.stringify(savedForm(key, saved.value[key]))),
  )

  /** Only what changed, in the form it is stored. */
  function payload(): UpsertAudiobookshelfSettingsPayload {
    return Object.fromEntries(changedKeys.value.map((key) => [key, savedForm(key, draft[key])]))
  }

  function reset(): void {
    Object.assign(draft, toDraft(settings.value))
  }

  /**
   * After a save: what was sent now shows as it is stored. Anything else stays, such as a half-filled
   * folder row, or folders suggested while the save was on its way.
   */
  function settle(sent: UpsertAudiobookshelfSettingsPayload): void {
    const stored = toDraft(settings.value)
    for (const key of keys) {
      if (key in sent && key !== 'pathMappings') Object.assign(draft, { [key]: stored[key] })
    }
    if (!sent.pathMappings) return
    const sentRows = new Set(sent.pathMappings.map(rowKey))
    draft.pathMappings = [...stored.pathMappings, ...draft.pathMappings.filter((row) => !sentRows.has(rowKey(row)))]
  }

  // A sync reads the settings again while the page may hold unsaved edits, so each field follows the
  // server only while it still shows what the server last said.
  watch(
    settings,
    (value) => {
      const incoming = toDraft(value)
      for (const key of keys) {
        if (JSON.stringify(draft[key]) === JSON.stringify(saved.value[key])) Object.assign(draft, { [key]: incoming[key] })
      }
      saved.value = toDraft(value)
    },
    { flush: 'sync' },
  )

  return { draft, changedKeys, payload, reset, settle }
}
