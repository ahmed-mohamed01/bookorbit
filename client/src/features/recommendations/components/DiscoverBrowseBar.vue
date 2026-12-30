<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown } from '@lucide/vue'
import type { DiscoverAwardId, DiscoverBrowseResponse, DiscoverBrowseSettings, DiscoverBrowseSource, DiscoverTaste } from '@bookorbit/types'
import { barButton } from '@/components/browse-header/browse-header'
import BrowseHeader from '@/components/browse-header/BrowseHeader.vue'
import BrowseLibraryPicker from '@/components/browse-header/BrowseLibraryPicker.vue'
import BrowseSearchField from '@/components/browse-header/BrowseSearchField.vue'
import BrowseViewControls from '@/components/browse-header/BrowseViewControls.vue'
import ViewHeaderDisplayControls from '@/components/view-header/ViewHeaderDisplayControls.vue'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useDisplaySettings, type BookViewMode } from '@/composables/useDisplaySettings'
import DiscoverHiddenMenu from './DiscoverHiddenMenu.vue'
import DiscoverPicksMenu from './DiscoverPicksMenu.vue'
import DiscoverSourcesMenu from './DiscoverSourcesMenu.vue'

const props = defineProps<{
  q: string
  placeholder: string
  offered?: DiscoverBrowseResponse['offered']
  settings?: DiscoverBrowseSettings | null
  libraryId?: number
  libraries: { id: number; name: string }[]
  viewMode: BookViewMode
  showSettings?: boolean
  picks?: { reviews: boolean | null | undefined; reviewsBusy: boolean; tastes: DiscoverTaste[]; pending: ReadonlySet<string> }
  /** Holds the place of "Your picks" while it is not known whether there is anything to offer. */
  reservePicks?: boolean
  /** The page's scroller; the title row folds as it scrolls. */
  scrollContainer?: HTMLElement | null
}>()
const emit = defineEmits<{
  search: [value: string]
  toggleSource: [value: DiscoverBrowseSource]
  toggleAward: [value: DiscoverAwardId]
  library: [value: number | null]
  'update:viewMode': [value: BookViewMode]
  hiddenChanged: []
  toggleReviews: []
  toggleTaste: [id: string]
}>()
const { t } = useI18n()
const { portraitCoverSize, gridGap, tableDensity } = useDisplaySettings()
const sources = computed(() => props.offered?.sources ?? [])
const sourcesOpen = ref(false)
const picksOpen = ref(false)
const viewControls = useTemplateRef<InstanceType<typeof BrowseViewControls>>('viewControls')
let picksFromMobile = false
watch(
  () => !!props.picks,
  (shown) => {
    if (!shown) {
      picksOpen.value = false
      picksFromMobile = false
    }
  },
)
const hidden = useTemplateRef<InstanceType<typeof DiscoverHiddenMenu>>('hidden')
const activeLibrary = computed(() => String(props.libraryId ?? props.settings?.libraryId ?? 'all'))

function clearSearch() {
  emit('search', '')
}
function handleSearch(value: string) {
  emit('search', value)
}
function handleSource(value: DiscoverBrowseSource) {
  emit('toggleSource', value)
}
function handleAward(value: DiscoverAwardId) {
  emit('toggleAward', value)
}
function handleLibrary(value: number | null) {
  emit('library', value)
}
function handleMode(value: BookViewMode) {
  emit('update:viewMode', value)
}
function handleSourcesOpen(value: boolean) {
  sourcesOpen.value = value
}
function openSources() {
  sourcesOpen.value = true
}
function openPicks() {
  picksFromMobile = true
  picksOpen.value = true
}
async function handlePicksOpen(value: boolean) {
  picksOpen.value = value
  if (value || !picksFromMobile) return
  picksFromMobile = false
  await nextTick()
  const controls = viewControls.value?.$el as HTMLElement | undefined
  controls?.querySelector<HTMLElement>('button[aria-haspopup="menu"]')?.focus()
}
function handleReviews() {
  emit('toggleReviews')
}
function handleTaste(id: string) {
  emit('toggleTaste', id)
}
function handleMenuLibrary(value: unknown) {
  emit('library', value === 'all' ? null : Number(value))
}
function openHiddenBooks() {
  hidden.value?.openBooks()
}
function openHiddenMutes() {
  hidden.value?.openMutes()
}
function openSettings() {
  hidden.value?.openSettings()
}
function handleHiddenChanged() {
  emit('hiddenChanged')
}
</script>

<template>
  <BrowseHeader
    :eyebrow="t('components.browseHeader.eyebrow.browse')"
    :title="t('titles.discover')"
    icon="Compass"
    fallback-icon="Compass"
    :scroll-container="scrollContainer"
    data-discover-shell
    class="max-md:[&>div:last-child]:h-auto max-md:[&>div:last-child]:min-h-12 max-md:[&>div:last-child]:flex-wrap max-md:[&>div:last-child]:gap-y-1 max-md:[&>div:last-child]:py-[5px] max-md:[&>div:last-child_button]:min-h-11 max-md:[&>div:last-child_button]:min-w-11 max-[699px]:[&_[data-testid=page-title-row]>span]:inline-grid! max-md:[&>div:last-child>div:first-child>span.truncate]:max-w-[4.25rem] max-[359px]:[&>div:last-child>div:first-child>span.truncate]:hidden md:max-[1023px]:[&>div:last-child>div:first-child>span.truncate]:hidden"
  >
    <template #tabs><slot name="tabs" /></template>
    <template #bar>
      <BrowseSearchField
        class="min-w-0 max-w-96 flex-1 max-md:basis-24!"
        :model-value="q"
        :placeholder="placeholder"
        @update:model-value="handleSearch"
        @clear="clearSearch"
      />
      <div
        data-discover-filters
        class="min-w-0 overflow-x-auto whitespace-nowrap [scrollbar-width:none] empty:hidden max-md:order-last max-md:basis-full"
      >
        <slot name="filters" />
      </div>
      <span class="hidden flex-1 min-[1200px]:block" aria-hidden="true" />
      <DiscoverSourcesMenu
        :sources="sources"
        :awards="offered?.awards ?? []"
        :settings="settings ?? null"
        :open="sourcesOpen"
        @update:open="handleSourcesOpen"
        @toggle-source="handleSource"
        @toggle-award="handleAward"
      />
      <DiscoverPicksMenu
        v-if="picks"
        v-bind="picks"
        :open="picksOpen"
        @update:open="handlePicksOpen"
        @toggle-reviews="handleReviews"
        @toggle-taste="handleTaste"
      />
      <span v-else-if="reservePicks" data-discover-picks-space aria-hidden="true" :class="cn(barButton, 'invisible max-md:hidden')">
        {{ t('recommendations.taste.picks') }}
        <ChevronDown :size="13" class="-ms-0.5" />
      </span>
      <div
        v-if="libraries.length > 1"
        class="shrink-0 max-md:hidden [&_button>span]:hidden min-[700px]:[&_button>span]:inline min-[700px]:[&_button>span]:max-w-20"
      >
        <BrowseLibraryPicker :libraries="libraries" :model-value="libraryId ?? settings?.libraryId ?? null" @update:model-value="handleLibrary" />
      </div>
      <BrowseViewControls
        ref="viewControls"
        :view-mode="viewMode"
        :allowed-view-modes="['grid', 'list']"
        :show-selection="false"
        @update:view-mode="handleMode"
      >
        <template #display>
          <ViewHeaderDisplayControls
            v-model:cover-size="portraitCoverSize"
            v-model:grid-gap="gridGap"
            v-model:row-density="tableDensity"
            :view-mode="viewMode"
          />
        </template>
        <template #mobile-menu>
          <DropdownMenuItem :disabled="!sources.length || !settings" @select="openSources">{{
            t('recommendations.browse.sourcesLabel')
          }}</DropdownMenuItem>
          <DropdownMenuItem v-if="picks" @select="openPicks">{{ t('recommendations.taste.picks') }}</DropdownMenuItem>
          <DropdownMenuSub v-if="libraries.length > 1">
            <DropdownMenuSubTrigger>{{ t('components.browseHeader.facets.library') }}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup :model-value="activeLibrary" @update:model-value="handleMenuLibrary">
                <DropdownMenuRadioItem value="all">{{ t('author.filters.allLibraries') }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem v-for="library in libraries" :key="library.id" :value="String(library.id)">{{
                  library.name
                }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem @select="openHiddenBooks">{{ t('recommendations.hidden.books') }}</DropdownMenuItem>
          <DropdownMenuItem @select="openHiddenMutes">{{ t('recommendations.hidden.mutes') }}</DropdownMenuItem>
          <DropdownMenuItem v-if="showSettings" @select="openSettings">{{ t('recommendations.v14.settings') }}</DropdownMenuItem>
        </template>
      </BrowseViewControls>
      <DiscoverHiddenMenu ref="hidden" :show-settings="showSettings" @changed="handleHiddenChanged" />
    </template>
  </BrowseHeader>
</template>
