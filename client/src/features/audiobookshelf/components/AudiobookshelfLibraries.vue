<script setup lang="ts">
// Which Audiobookshelf libraries take part, and which folders on the two servers are the same.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, WandSparkles } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { AudiobookshelfPathMapping, AudiobookshelfPathMappingSuggestion } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { PATH_MAPPING_MAX_ROWS } from '../audiobookshelf.constants'
import type { AudiobookshelfDraft } from '../composables/useAudiobookshelfDraft'
import { useAudiobookshelfSettings } from '../composables/useAudiobookshelfSettings'
import AudiobookshelfPathMappings from './AudiobookshelfPathMappings.vue'

const TEXT = 'settings.integrations.audiobookshelf.'
const draft = defineModel<AudiobookshelfDraft>({ required: true })
const { t } = useI18n()
const { saving, suggestingMappings, error, libraries, librariesLoading, librariesError, localFolderPaths, suggestPathMappings } =
  useAudiobookshelfSettings()

const included = computed(() => libraries.value.filter((library) => !draft.value.excludedLibraryIds.includes(library.id)))
// Follows the switches as they stand, not as saved, so turning a library off removes its folders from
// the mapping choices at once.
const absFolderPaths = computed(() => [...new Set(included.value.flatMap((library) => library.folderPaths))].sort())

function isOn(id: string): boolean {
  return !draft.value.excludedLibraryIds.includes(id)
}

function isLast(id: string): boolean {
  return isOn(id) && included.value.length <= 1
}

function toggleLibrary(id: string): void {
  if (isLast(id)) return
  draft.value.excludedLibraryIds = isOn(id)
    ? [...draft.value.excludedLibraryIds, id]
    : draft.value.excludedLibraryIds.filter((excluded) => excluded !== id)
}

function mappingKey(mapping: AudiobookshelfPathMapping): string {
  return JSON.stringify([mapping.absPrefix.trim(), mapping.localPrefix.trim()])
}

// Suggestions land as ordinary rows the user can still edit, reorder or drop, and are only persisted
// by the usual save. Rows already present are skipped and the editor's row cap still applies.
function appendSuggestedMappings(suggestions: AudiobookshelfPathMappingSuggestion[]): AudiobookshelfPathMappingSuggestion[] {
  const present = new Set(draft.value.pathMappings.map(mappingKey))
  const rows = [...draft.value.pathMappings]
  const added: AudiobookshelfPathMappingSuggestion[] = []
  for (const suggestion of suggestions) {
    if (rows.length >= PATH_MAPPING_MAX_ROWS) break
    const key = mappingKey(suggestion)
    if (present.has(key)) continue
    present.add(key)
    rows.push({ absPrefix: suggestion.absPrefix, localPrefix: suggestion.localPrefix })
    added.push(suggestion)
  }
  draft.value.pathMappings = rows
  return added
}

function suggestionSummary(added: AudiobookshelfPathMappingSuggestion[], scannedItems: number): string {
  const mappings = added.length === 1 ? '1 mapping' : `${added.length} mappings`
  const books = scannedItems === 1 ? '1 book' : `${scannedItems} books`
  const support = added.map((suggestion) => suggestion.supportCount).join(', ')
  return `${mappings} suggested from ${books} (${support} matching items)`
}

async function handleSuggestMappings(): Promise<void> {
  const result = await suggestPathMappings()
  if (!result) {
    toast.error(error.value ?? 'Failed to suggest folder mappings')
    return
  }
  const added = appendSuggestedMappings(result.suggestions)
  if (added.length === 0) {
    toast.info(`No new folder mappings found in ${result.scannedItems} books`)
    return
  }
  toast.success(suggestionSummary(added, result.scannedItems))
}
</script>

<template>
  <section aria-labelledby="audiobookshelf-libraries-title">
    <SettingsStrip title-id="audiobookshelf-libraries-title" :title="t(`${TEXT}libraries.title`)">
      <p v-if="libraries.length" class="shrink-0 text-xs text-muted-foreground tabular-nums">
        {{ t(`${TEXT}data.onCount`, { on: included.length, total: libraries.length }) }}
      </p>
    </SettingsStrip>
    <div class="grid @min-[56rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
      <div class="min-w-0 px-4 py-4 md:px-6 md:pb-5">
        <h4 class="settings-label">{{ t(`${TEXT}libraries.list`) }}</h4>
        <p class="settings-hint settings-prose">{{ t(`${TEXT}libraries.hint`) }}</p>
        <p v-if="librariesLoading" role="status" class="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 class="size-4 animate-spin" aria-hidden="true" />
          {{ t(`${TEXT}libraries.loading`) }}
        </p>
        <p v-else-if="librariesError" role="alert" class="mt-3 text-sm text-destructive">{{ librariesError }}</p>
        <p v-else-if="libraries.length === 0" class="mt-3 text-sm text-muted-foreground">{{ t(`${TEXT}libraries.none`) }}</p>
        <ul v-else class="mt-2 divide-y divide-border/70">
          <li v-for="library in libraries" :key="library.id" class="flex items-center justify-between gap-3 py-2.5">
            <label :for="`audiobookshelf-library-${library.id}`" class="min-w-0 flex-1 cursor-pointer truncate text-sm font-medium">{{
              library.name
            }}</label>
            <ToggleSwitch
              :id="`audiobookshelf-library-${library.id}`"
              :model-value="isOn(library.id)"
              :disabled="isLast(library.id)"
              :title="isLast(library.id) ? t(`${TEXT}libraries.last`) : undefined"
              @update:model-value="toggleLibrary(library.id)"
            />
          </li>
        </ul>
      </div>
      <AudiobookshelfPathMappings
        v-model="draft.pathMappings"
        class="min-w-0 border-t border-border px-4 py-4 md:px-6 md:pb-5 @min-[56rem]:border-s @min-[56rem]:border-t-0"
        :disabled="saving || suggestingMappings"
        :abs-folder-paths="absFolderPaths"
        :local-folder-paths="localFolderPaths"
      >
        <template #actions>
          <Button
            variant="outline"
            size="sm"
            type="button"
            :disabled="saving || suggestingMappings"
            data-testid="suggest-path-mappings"
            @click="handleSuggestMappings"
          >
            <Loader2 v-if="suggestingMappings" :size="13" class="animate-spin" aria-hidden="true" />
            <WandSparkles v-else :size="13" aria-hidden="true" />
            {{ t(TEXT + (suggestingMappings ? 'folders.suggesting' : 'folders.suggest')) }}
          </Button>
        </template>
      </AudiobookshelfPathMappings>
    </div>
  </section>
</template>
