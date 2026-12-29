<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Library, WebSerialKind, WebSerialPackaging } from '@bookorbit/types'
import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsNumber from '@/features/settings/fork/SettingsNumber.vue'
import SettingsOption from '@/features/settings/fork/SettingsOption.vue'
import SettingsSegmented from '@/features/settings/fork/SettingsSegmented.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { formatNumber } from '@/i18n/formatters'
import { MAX_CONCURRENT_JOBS, MAX_INDEX_DAILY_BUDGET, MIN_CONCURRENT_JOBS, MIN_INDEX_DAILY_BUDGET } from '../../lib/settingsDraft'
import { useWebSerialSettingsContext } from './settingsContext'
import { libraryAcceptsKind } from './settingsLib'

type NovelPackaging = Extract<WebSerialPackaging, 'volume' | 'series'>

const KINDS: WebSerialKind[] = ['manga', 'novel']
const VOLUMES = 12
const PACKAGINGS: NovelPackaging[] = ['volume', 'series']
const JOB_OPTIONS = Array.from({ length: MAX_CONCURRENT_JOBS - MIN_CONCURRENT_JOBS + 1 }, (_, index) => ({
  value: MIN_CONCURRENT_JOBS + index,
  label: String(MIN_CONCURRENT_JOBS + index),
}))

defineProps<{ /** Whether this server keeps its own index of light novels. */ indexed: boolean }>()

const { t } = useI18n()
const { libraries } = useLibraries()
const { draft, indexBudgetInvalid } = useWebSerialSettingsContext()

const packagings = computed(() =>
  PACKAGINGS.map((value) => ({
    key: value,
    value,
    label: t(`webSerials.settings.defaults.packaging.${value}`),
    hint: t(`webSerials.settings.defaults.packaging.hints.${value}`),
  })),
)
const packaging = computed<NovelPackaging>({
  get: () => (draft.novel.defaultPackaging === 'series' ? 'series' : 'volume'),
  set: (value) => {
    draft.novel.defaultPackaging = value
  },
})

function optionsFor(kind: WebSerialKind): Library[] {
  const accepted = libraries.value.filter((library) => libraryAcceptsKind(library, kind))
  const current = libraries.value.find((library) => library.id === draft[kind].targetLibraryId)
  return current && !accepted.includes(current) ? [...accepted, current] : accepted
}

function foldersFor(kind: WebSerialKind) {
  return libraries.value.find((library) => library.id === draft[kind].targetLibraryId)?.folders ?? []
}

function handleLibrary(kind: WebSerialKind, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  draft[kind].targetLibraryId = value === '' ? null : Number(value)
  draft[kind].targetFolderId = foldersFor(kind)[0]?.id ?? null
}

function handleFolder(kind: WebSerialKind, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  draft[kind].targetFolderId = value === '' ? null : Number(value)
}
</script>

<template>
  <div>
    <section aria-labelledby="web-serials-defaults">
      <SettingsStrip title-id="web-serials-defaults" :title="t('webSerials.settings.defaults.title')" />
      <div class="divide-y divide-border">
        <SettingsOption
          v-for="kind in KINDS"
          :key="kind"
          :control-id="`web-serials-${kind}-library`"
          :label="t(`webSerials.settings.defaults.${kind}.label`)"
          :hint="t('webSerials.settings.defaults.libraryHint')"
        >
          <select
            :id="`web-serials-${kind}-library`"
            class="select-field w-full @min-[36rem]:w-56"
            :value="draft[kind].targetLibraryId ?? ''"
            @change="handleLibrary(kind, $event)"
          >
            <option value="">{{ t('webSerials.settings.defaults.noLibrary') }}</option>
            <option v-for="library in optionsFor(kind)" :key="library.id" :value="library.id" :disabled="library.readOnly">
              {{ library.readOnly ? t('library.readOnly.option', { name: library.name }) : library.name }}
            </option>
          </select>
          <select
            v-if="foldersFor(kind).length > 1"
            class="select-field w-full @min-[36rem]:w-56"
            :aria-label="t('webSerials.settings.defaults.folder')"
            :value="draft[kind].targetFolderId ?? ''"
            @change="handleFolder(kind, $event)"
          >
            <option v-if="draft[kind].targetFolderId === null" value="">{{ t('webSerials.settings.defaults.folderDefault') }}</option>
            <option v-for="folder in foldersFor(kind)" :key="folder.id" :value="folder.id" :title="folder.path">{{ folder.path }}</option>
          </select>
        </SettingsOption>
      </div>
    </section>

    <section aria-labelledby="web-serials-packaging">
      <SettingsStrip title-id="web-serials-packaging" :title="t('webSerials.settings.defaults.packaging.label')">
        <p class="min-w-0 text-end text-xs text-muted-foreground">{{ t('webSerials.settings.defaults.packaging.hint') }}</p>
      </SettingsStrip>
      <SettingsChoices v-model="packaging" name="web-serials-packaging" labelledby="web-serials-packaging" :options="packagings">
        <template #art="{ value, selected }">
          <span class="flex w-full gap-1.5" :class="selected ? 'text-primary' : 'text-muted-foreground'">
            <template v-if="value === 'volume'">
              <span v-for="volume in VOLUMES" :key="volume" class="h-14.5 flex-1 rounded-[3px] bg-current opacity-50" />
            </template>
            <span v-else class="h-14.5 w-full rounded-[3px] bg-current opacity-50" />
          </span>
        </template>
      </SettingsChoices>
    </section>

    <section aria-labelledby="web-serials-downloads">
      <SettingsStrip title-id="web-serials-downloads" :title="t('webSerials.settings.defaults.limits')" />
      <div class="divide-y divide-border">
        <SettingsOption :label="t('webSerials.settings.defaults.maxJobs.label')" :hint="t('webSerials.settings.defaults.maxJobs.hint')">
          <SettingsSegmented
            v-model="draft.maxConcurrentJobs"
            :options="JOB_OPTIONS"
            :label="t('webSerials.settings.defaults.maxJobs.label')"
            data-testid="web-serials-max-jobs"
            large
          />
        </SettingsOption>
        <SettingsOption
          v-if="indexed || indexBudgetInvalid"
          control-id="web-serials-index-budget"
          :label="t('webSerials.settings.novelIndex.budget.label')"
          :hint="t('webSerials.settings.novelIndex.budget.hint')"
          :error="
            indexBudgetInvalid
              ? t('webSerials.settings.novelIndex.budget.invalid', { min: MIN_INDEX_DAILY_BUDGET, max: formatNumber(MAX_INDEX_DAILY_BUDGET) })
              : null
          "
        >
          <SettingsNumber
            id="web-serials-index-budget"
            v-model="draft.novel.indexDailyBudget"
            :min="MIN_INDEX_DAILY_BUDGET"
            :max="MAX_INDEX_DAILY_BUDGET"
            :invalid="indexBudgetInvalid"
          />
        </SettingsOption>
      </div>
    </section>
  </div>
</template>
