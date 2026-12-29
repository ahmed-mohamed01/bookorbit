import {
  audiobookshelfSettings as settings,
  audiobookshelfSettingsError as error,
  audiobookshelfSettingsRequest,
  currentAudiobookshelfRequest,
  invalidateAudiobookshelfSyncSettings,
  onAudiobookshelfReset,
  resetAudiobookshelfSettings,
} from '../api/cached-settings'
import { ref } from 'vue'
import type {
  AudiobookshelfConnectionTestPayload,
  AudiobookshelfConnectionTestResult,
  AudiobookshelfLibrary,
  AudiobookshelfMappingSuggestions,
  UpsertAudiobookshelfSettingsPayload,
} from '@bookorbit/types'
import {
  disconnectAudiobookshelf,
  fetchAudiobookshelfLibraries,
  suggestAudiobookshelfPathMappings,
  testAudiobookshelfConnection,
  updateAudiobookshelfSettings,
} from '../api/audiobookshelf.api'

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const suggestingMappings = ref(false)
const testError = ref<string | null>(null)
const libraries = ref<AudiobookshelfLibrary[]>([])
const localFolderPaths = ref<string[]>([])
const librariesLoading = ref(false)
const librariesError = ref<string | null>(null)

let currentLibraryRequestId = 0
let currentSettingsRequestId = 0

onAudiobookshelfReset(() => {
  currentLibraryRequestId++
  currentSettingsRequestId++
  loading.value = false
  saving.value = false
  testing.value = false
  suggestingMappings.value = false
  testError.value = null
  libraries.value = []
  localFolderPaths.value = []
  librariesLoading.value = false
  librariesError.value = null
})

export function useAudiobookshelfSettings() {
  async function fetchSettings(options: { force?: boolean } = {}): Promise<void> {
    const requestId = ++currentSettingsRequestId
    loading.value = true
    error.value = null
    try {
      await audiobookshelfSettingsRequest.get(options)
    } catch {
      // The shared loader records errors only for the current request.
    } finally {
      if (requestId === currentSettingsRequestId) loading.value = false
    }
  }

  async function fetchLibraries(): Promise<void> {
    const requestId = ++currentLibraryRequestId
    librariesLoading.value = true
    librariesError.value = null
    try {
      const nextLibraries = await fetchAudiobookshelfLibraries()
      if (requestId === currentLibraryRequestId) {
        libraries.value = nextLibraries.libraries
        localFolderPaths.value = nextLibraries.localFolderPaths
      }
    } catch (err) {
      if (requestId === currentLibraryRequestId) {
        librariesError.value = err instanceof Error ? err.message : 'Failed to load Audiobookshelf libraries'
      }
    } finally {
      if (requestId === currentLibraryRequestId) librariesLoading.value = false
    }
  }

  async function saveSettings(payload: UpsertAudiobookshelfSettingsPayload): Promise<boolean> {
    const isCurrent = currentAudiobookshelfRequest()
    const credentialsChanged = Boolean(payload.serverUrl || payload.apiToken)
    saving.value = true
    error.value = null
    try {
      const nextSettings = await updateAudiobookshelfSettings(payload)
      if (!isCurrent()) return false
      invalidateAudiobookshelfSyncSettings()
      settings.value = nextSettings
      if (credentialsChanged && nextSettings.serverUrl && nextSettings.tokenConfigured) {
        await fetchLibraries()
      }
      return isCurrent()
    } catch (err) {
      if (isCurrent()) error.value = err instanceof Error ? err.message : 'Failed to save Audiobookshelf settings'
      return false
    } finally {
      if (isCurrent()) saving.value = false
    }
  }

  // Returns the inferred mappings on success (the caller decides which rows to add) and null on
  // failure, where `error` carries the reason. Nothing is saved: the user still saves the rows.
  async function suggestPathMappings(): Promise<AudiobookshelfMappingSuggestions | null> {
    const isCurrent = currentAudiobookshelfRequest()
    error.value = null
    suggestingMappings.value = true
    try {
      const result = await suggestAudiobookshelfPathMappings()
      return isCurrent() ? result : null
    } catch (err) {
      if (isCurrent()) error.value = err instanceof Error ? err.message : 'Failed to suggest folder mappings'
      return null
    } finally {
      if (isCurrent()) suggestingMappings.value = false
    }
  }

  async function disconnect(): Promise<boolean> {
    const isCurrent = currentAudiobookshelfRequest()
    saving.value = true
    error.value = null
    try {
      await disconnectAudiobookshelf()
      if (!isCurrent()) return false
      resetAudiobookshelfSettings()
      return true
    } catch (err) {
      if (isCurrent()) error.value = err instanceof Error ? err.message : 'Failed to disconnect Audiobookshelf'
      return false
    } finally {
      if (isCurrent()) saving.value = false
    }
  }

  async function testConnection(payload: AudiobookshelfConnectionTestPayload): Promise<AudiobookshelfConnectionTestResult> {
    if (saving.value) {
      testError.value = 'Wait for the current Audiobookshelf settings change to finish'
      return { success: false, error: testError.value }
    }
    const isCurrent = currentAudiobookshelfRequest()
    testing.value = true
    testError.value = null
    try {
      const result = await testAudiobookshelfConnection(payload)
      return isCurrent() ? result : { success: false }
    } catch (err) {
      if (!isCurrent()) return { success: false }
      testError.value = err instanceof Error ? err.message : 'Failed to test Audiobookshelf connection'
      return { success: false, error: testError.value }
    } finally {
      if (isCurrent()) testing.value = false
    }
  }

  return {
    settings,
    loading,
    saving,
    testing,
    suggestingMappings,
    error,
    testError,
    libraries,
    localFolderPaths,
    librariesLoading,
    librariesError,
    fetchSettings,
    fetchLibraries,
    saveSettings,
    suggestPathMappings,
    disconnect,
    testConnection,
  }
}
