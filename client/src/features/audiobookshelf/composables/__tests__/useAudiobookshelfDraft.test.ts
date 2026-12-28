import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { AudiobookshelfSettings } from '@bookorbit/types'
import { useAudiobookshelfDraft } from '../useAudiobookshelfDraft'

const base = {
  serverUrl: 'https://abs.example.com',
  tokenConfigured: true,
  enabled: true,
  syncStatus: true,
  syncPosition: true,
  pushPosition: false,
  syncSessions: true,
  excludedLibraryIds: ['b', 'a'],
  pathMappings: [{ absPrefix: '/abs', localPrefix: '/books' }],
} as unknown as AudiobookshelfSettings

describe('useAudiobookshelfDraft', () => {
  it('sends only what changed, tidied', () => {
    const { draft, changedKeys, payload } = useAudiobookshelfDraft(ref(base))
    draft.excludedLibraryIds = ['a', 'b']
    draft.pathMappings.push({ absPrefix: '/half', localPrefix: ' ' })
    expect(changedKeys.value).toEqual([])
    draft.enabled = false
    draft.apiToken = ' new '
    expect(payload()).toEqual({ apiToken: 'new', enabled: false })
  })

  it('follows the server except where there is an unsaved edit', () => {
    const settings = ref<AudiobookshelfSettings | null>(base)
    const { draft, changedKeys } = useAudiobookshelfDraft(settings)
    draft.serverUrl = 'https://new.example.com'
    settings.value = { ...base, serverUrl: 'https://other.example.com', syncStatus: false }
    expect(draft.serverUrl).toBe('https://new.example.com')
    expect(draft.syncStatus).toBe(false)
    expect(changedKeys.value).toEqual(['serverUrl'])
  })

  it('preserves a half-filled mapping through a refresh without adding it to the payload', () => {
    const settings = ref<AudiobookshelfSettings | null>(base)
    const { draft, payload, changedKeys, reset } = useAudiobookshelfDraft(settings)
    draft.pathMappings.push({ absPrefix: '/half', localPrefix: '' })
    settings.value = { ...base, tokenRejected: true }

    expect(draft.pathMappings[1]).toEqual({ absPrefix: '/half', localPrefix: '' })
    expect(payload()).toEqual({})

    draft.pathMappings[1]!.localPrefix = ' /local '
    settings.value = { ...base, pathMappings: [...base.pathMappings, { absPrefix: '/half', localPrefix: '/local' }] }
    expect(changedKeys.value).toEqual([])
    reset()
    expect(draft.pathMappings[1]?.localPrefix).toBe('/local')
  })

  it('shows what was saved as stored, and keeps the rows and fields the save did not carry', () => {
    const settings = ref<AudiobookshelfSettings | null>(base)
    const { draft, changedKeys, payload, settle } = useAudiobookshelfDraft(settings)
    draft.apiToken = ' new '
    draft.serverUrl = 'https://new.example.com/ '
    draft.pathMappings.push({ absPrefix: ' /more ', localPrefix: '/local' }, { absPrefix: '/half', localPrefix: '' })
    const sent = payload()
    // Suggested while the save was on its way.
    draft.pathMappings.push({ absPrefix: '/late', localPrefix: '/late-local' })
    draft.syncStatus = false
    settings.value = { ...base, serverUrl: 'https://new.example.com', pathMappings: sent.pathMappings! }
    settle(sent)

    expect(draft.apiToken).toBe('')
    expect(draft.serverUrl).toBe('https://new.example.com')
    expect(draft.pathMappings).toEqual([
      { absPrefix: '/abs', localPrefix: '/books' },
      { absPrefix: '/more', localPrefix: '/local' },
      { absPrefix: '/half', localPrefix: '' },
      { absPrefix: '/late', localPrefix: '/late-local' },
    ])
    expect(changedKeys.value).toEqual(['syncStatus', 'pathMappings'])
  })

  it('goes back to the saved values, and starts with every book syncing', () => {
    const { draft, changedKeys, reset } = useAudiobookshelfDraft(ref(base))
    draft.enabled = false
    draft.pathMappings = []
    reset()
    expect(changedKeys.value).toEqual([])
    expect(draft.pathMappings).toEqual([{ absPrefix: '/abs', localPrefix: '/books' }])
    expect(useAudiobookshelfDraft(ref(null)).draft.enabled).toBe(true)
  })
})
