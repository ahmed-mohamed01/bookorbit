<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type {
  DiscoverAwardId,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverBrowseSort,
  DiscoverBrowseSource,
  TableDensity,
} from '@bookorbit/types'
import BrowseHeader from '@/components/browse-header/BrowseHeader.vue'
import BrowseInlineGroup from '@/components/browse-header/BrowseInlineGroup.vue'
import BrowsePanel from '@/components/browse-header/BrowsePanel.vue'
import BrowseLibraryPicker from '@/components/browse-header/BrowseLibraryPicker.vue'
import BrowseSearchField from '@/components/browse-header/BrowseSearchField.vue'
import BrowseSortControl from '@/components/browse-header/BrowseSortControl.vue'
import BrowseViewControls from '@/components/browse-header/BrowseViewControls.vue'
import { barButton, barButtonOn, barDivider } from '@/components/browse-header/browse-header'
import ViewHeaderDisplayControls from '@/components/view-header/ViewHeaderDisplayControls.vue'
import type { BookViewMode } from '@/composables/useDisplaySettings'
import { formatNumber } from '@/i18n/formatters'
import DiscoverSourceTabs from './DiscoverSourceTabs.vue'

const props = defineProps<{
  q: string
  title?: string
  sort?: DiscoverBrowseSort
  offered?: DiscoverBrowseResponse['offered']
  settings?: DiscoverBrowseSettings | null
  libraryId?: number
  libraries?: { id: number; name: string }[]
  viewMode: BookViewMode
  coverSize: number
  gridGap: number
  rowDensity: TableDensity
  scrollContainer?: HTMLElement | null
}>()

const emit = defineEmits<{
  search: [value: string]
  sort: [value: DiscoverBrowseSort]
  toggleSource: [value: DiscoverBrowseSource]
  toggleAward: [value: DiscoverAwardId]
  pageSize: [value: DiscoverBrowseSettings['pageSize']]
  library: [value: number | null]
  'update:viewMode': [value: BookViewMode]
  'update:coverSize': [value: number]
  'update:gridGap': [value: number]
  'update:rowDensity': [value: TableDensity]
}>()

const { t } = useI18n()
const sourceOrder = ['for_you', 'top_picks', 'npr', 'goodreads', 'guardian', 'hardcover', 'awards'] as const
const sortOptions = ['newest', 'oldest', 'source'] as const
const rowsOpen = ref(false)
const pageSizes = [10, 20, 50] as const
const sources = computed(() => sourceOrder.filter((source) => props.offered?.sources.includes(source)))

function clearSearch() {
  emit('search', '')
}

function handleSearch(value: string) {
  emit('search', value)
}

function handleSort(value: DiscoverBrowseSort) {
  emit('sort', value)
}

function handleSource(source: DiscoverBrowseSource) {
  emit('toggleSource', source)
}

function handleAward(award: DiscoverAwardId) {
  emit('toggleAward', award)
}

function handleLibrary(value: number | null) {
  emit('library', value)
}

function handlePageSize(size: DiscoverBrowseSettings['pageSize']) {
  rowsOpen.value = false
  if (size !== props.settings?.pageSize) emit('pageSize', size)
}

function handleViewMode(value: BookViewMode) {
  emit('update:viewMode', value)
}

function handleCoverSize(value: number) {
  emit('update:coverSize', value)
}

function handleGridGap(value: number) {
  emit('update:gridGap', value)
}

function handleRowDensity(value: TableDensity) {
  emit('update:rowDensity', value)
}
</script>

<template>
  <BrowseHeader
    :eyebrow="t('components.browseHeader.eyebrow.browse')"
    :title="title ?? t('titles.discover')"
    icon="Compass"
    fallback-icon="Compass"
    :scroll-container="scrollContainer"
    class="max-md:[&>div:last-child]:h-auto! max-md:[&>div:last-child]:flex-wrap max-md:[&>div:last-child]:py-1.5"
    :class="sources.length && 'md:max-2xl:[&>div:last-child>div:first-child.shrink-0>span:last-child]:sr-only'"
  >
    <template v-if="$slots.subtitle" #below>
      <div class="space-y-0.5 text-[13px] text-muted-foreground"><slot name="subtitle" /></div>
    </template>
    <template #bar>
      <BrowseSearchField
        class="max-md:basis-36 md:me-auto md:max-w-md"
        :model-value="q"
        :placeholder="t('recommendations.browse.searchPlaceholder')"
        @update:model-value="handleSearch"
        @clear="clearSearch"
      />
      <span v-if="sort" :class="barDivider" class="hidden sm:max-md:block 2xl:block" aria-hidden="true" />
      <BrowseSortControl
        v-if="sort"
        :label="t(`recommendations.browse.sort.${sort}`)"
        direction="desc"
        hide-direction
        :changed="sort !== 'newest'"
        popover-class="w-44 p-2"
        class="md:max-2xl:[&_button>span]:hidden md:max-2xl:[&_button>svg:last-child]:hidden"
      >
        <button
          v-for="option in sortOptions"
          :key="option"
          type="button"
          :aria-pressed="option === sort"
          class="block w-full rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted aria-pressed:font-semibold"
          @click="handleSort(option)"
        >
          {{ t(`recommendations.browse.sort.${option}`) }}
        </button>
      </BrowseSortControl>
      <BrowseInlineGroup
        v-if="sources.length"
        :label="t('recommendations.browse.sourcesLabel')"
        :active="sources.some((source) => settings?.sourcesOff.includes(source)) || Boolean(settings?.awardsOff.length)"
        :show-label="false"
        hide-on-phone
      >
        <DiscoverSourceTabs
          :sources="sources"
          :awards="offered?.awards ?? []"
          :settings="settings ?? null"
          @toggle-source="handleSource"
          @toggle-award="handleAward"
        />
      </BrowseInlineGroup>
      <!-- Shown on phones too: the saved library scopes what counts as owned on every device. -->
      <div v-if="libraries && libraries.length > 1" class="shrink-0 [&_button>span]:max-w-24 [&_button>span]:max-2xl:hidden">
        <BrowseLibraryPicker :libraries="libraries" :model-value="libraryId ?? settings?.libraryId ?? null" @update:model-value="handleLibrary" />
      </div>
      <BrowsePanel v-if="settings" v-model:open="rowsOpen" :title="t('recommendations.browse.rowsPerPage')" content-class="w-32 p-2">
        <template #trigger>
          <button
            type="button"
            :class="[barButton, settings.pageSize !== 20 && barButtonOn, 'shrink-0 tabular-nums']"
            :aria-label="t('recommendations.browse.rowsPerPage')"
            :title="t('recommendations.browse.rowsPerPage')"
          >
            {{ t('recommendations.browse.perPage', { count: settings.pageSize, shown: formatNumber(settings.pageSize) }) }}
            <ChevronDown :size="13" class="-ms-0.5 text-muted-foreground" aria-hidden="true" />
          </button>
        </template>
        <button
          v-for="size in pageSizes"
          :key="size"
          type="button"
          :aria-pressed="size === settings.pageSize"
          class="block w-full rounded-sm px-2 py-1.5 text-start text-sm tabular-nums hover:bg-muted aria-pressed:font-semibold"
          @click="handlePageSize(size)"
        >
          {{ formatNumber(size) }}
        </button>
      </BrowsePanel>
      <span :class="barDivider" class="hidden sm:max-md:block 2xl:block" aria-hidden="true" />
      <BrowseViewControls :view-mode="viewMode" :allowed-view-modes="['grid', 'list']" :show-selection="false" @update:view-mode="handleViewMode">
        <template #display>
          <ViewHeaderDisplayControls
            :view-mode="viewMode"
            :cover-size="coverSize"
            :grid-gap="gridGap"
            :row-density="rowDensity"
            @update:cover-size="handleCoverSize"
            @update:grid-gap="handleGridGap"
            @update:row-density="handleRowDensity"
          />
        </template>
      </BrowseViewControls>
      <div v-if="sources.length" class="order-last min-w-0 basis-full md:hidden">
        <DiscoverSourceTabs
          :sources="sources"
          :awards="offered?.awards ?? []"
          :settings="settings ?? null"
          @toggle-source="handleSource"
          @toggle-award="handleAward"
        />
      </div>
    </template>
  </BrowseHeader>
</template>
