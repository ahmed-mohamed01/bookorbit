<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { AlertCircle, ChevronLeft, ChevronRight, Loader2, RefreshCw, Search } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { AudiobookshelfBookState, AudiobookshelfBookStateBucket } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { currentAudiobookshelfRequest } from '../api/cached-settings'
import { useAudiobookshelfLinkedBooks } from '../composables/useAudiobookshelfLinkedBooks'
import { useAudiobookshelfSettings } from '../composables/useAudiobookshelfSettings'
import AudiobookshelfBookRow from './AudiobookshelfBookRow.vue'

const TEXT = 'settings.integrations.audiobookshelf.books.'
const FILTER_DEBOUNCE_MS = 300
const TEXT_KEY: Record<AudiobookshelfBookStateBucket, string> = {
  linked: 'linked',
  selected: 'selected',
  'needs-review': 'needsReview',
  unmatched: 'unmatched',
}

const { t } = useI18n()
const { settings } = useAudiobookshelfSettings()
const {
  pages,
  searchQuery,
  loading,
  bucketLoading,
  rescanning,
  cleaningUp,
  error,
  bucketErrors,
  actionId,
  loadBucket,
  loadAllBuckets,
  setSearchQuery,
  confirmMatch,
  linkBook,
  unlinkBook,
  setExcluded,
  syncBook,
  rescan,
} = useAudiobookshelfLinkedBooks()

const chosenOnly = computed(() => settings.value?.enabled === false)
const buckets = computed<AudiobookshelfBookStateBucket[]>(() =>
  chosenOnly.value ? ['linked', 'selected', 'needs-review', 'unmatched'] : ['linked', 'needs-review', 'unmatched'],
)
const active = ref<AudiobookshelfBookStateBucket>('linked')
const page = computed(() => pages[active.value])
const pageCount = computed(() => Math.max(1, Math.ceil(page.value.total / page.value.pageSize)))
const range = computed(() => ({
  from: page.value.page * page.value.pageSize + 1,
  to: Math.min((page.value.page + 1) * page.value.pageSize, page.value.total),
  total: page.value.total,
}))
const emptyText = computed(() => t(`${TEXT}empty.${searchQuery.value ? 'search' : TEXT_KEY[active.value]}`))

const filterText = ref(searchQuery.value)
let disposed = false
const filter = useDebounceFn((isCurrent: () => boolean) => {
  if (!disposed && isCurrent()) void setSearchQuery(filterText.value)
}, FILTER_DEBOUNCE_MS)

watch(chosenOnly, (only) => {
  // The page opens on the settings it already had, so the first load may have skipped this list.
  if (only) void loadBucket('selected', 0)
  else if (active.value === 'selected') active.value = 'linked'
})

onMounted(loadAllBuckets)
onUnmounted(() => {
  disposed = true
})

function select(bucket: AudiobookshelfBookStateBucket): void {
  active.value = bucket
}

function handleFilter(event: Event): void {
  filterText.value = (event.target as HTMLInputElement).value
  void filter(currentAudiobookshelfRequest())
}

async function act(action: Promise<boolean>, doneKey: string, item: AudiobookshelfBookState): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const succeeded = await action
  if (!isCurrent()) return
  if (succeeded) toast.success(t(TEXT + doneKey, { title: item.absTitle }))
  else toast.error(error.value ?? t(`${TEXT}actionFailed`))
}

function handleToggle(item: AudiobookshelfBookState, on: boolean): void {
  void act(setExcluded(item.absLibraryItemId, !on), on ? 'turnedOn' : 'turnedOff', item)
}

async function handleSync(item: AudiobookshelfBookState): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const updated = await syncBook(item.absLibraryItemId)
  if (!isCurrent()) return
  if (!updated) toast.error(error.value ?? t(`${TEXT}actionFailed`))
  else if (updated.syncError) toast.error(t(`${TEXT}lastError`, { error: updated.syncError }))
  else toast.success(t(`${TEXT}synced`, { title: updated.absTitle }))
}

function handleConfirm(item: AudiobookshelfBookState): void {
  void act(confirmMatch(item.absLibraryItemId), 'confirmed', item)
}

function handleUnlink(item: AudiobookshelfBookState): void {
  void act(unlinkBook(item.absLibraryItemId), 'unlinked', item)
}

function handleLink(item: AudiobookshelfBookState, bookId: number): void {
  void act(linkBook(item.absLibraryItemId, bookId), 'linkedDone', item)
}

async function handleRescan(): Promise<void> {
  const isCurrent = currentAudiobookshelfRequest()
  const succeeded = await rescan()
  if (!isCurrent()) return
  if (succeeded) toast.success(t(`${TEXT}rescanned`))
  else toast.error(error.value ?? t(`${TEXT}rescanFailed`))
}

function turnPage(step: number): void {
  const next = page.value.page + step
  if (next >= 0 && next < pageCount.value) void loadBucket(active.value, next)
}

function retry(): void {
  void loadBucket(active.value)
}
</script>

<template>
  <section aria-labelledby="audiobookshelf-books-title" class="@container overflow-clip rounded-lg border border-border bg-card shadow-xs">
    <SettingsStrip class="border-t-0" title-id="audiobookshelf-books-title" :title="t(`${TEXT}title`)">
      <Button variant="ghost" size="sm" type="button" :disabled="rescanning || cleaningUp || loading" @click="handleRescan">
        <RefreshCw :size="13" :class="{ 'animate-spin': rescanning }" aria-hidden="true" />
        {{ t(TEXT + (rescanning ? 'rescanning' : 'rescan')) }}
      </Button>
    </SettingsStrip>

    <div
      class="flex flex-col gap-3 border-b border-border px-4 pt-3 md:px-6 @min-[52rem]:flex-row-reverse @min-[52rem]:items-end @min-[52rem]:justify-between"
    >
      <div class="relative @min-[52rem]:mb-2 @min-[52rem]:w-72">
        <Search class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          class="settings-control ps-8"
          :value="filterText"
          :placeholder="t(`${TEXT}search`)"
          :aria-label="t(`${TEXT}search`)"
          @input="handleFilter"
        />
      </div>
      <div role="tablist" :aria-label="t(`${TEXT}title`)" class="-mb-px flex gap-1 overflow-x-auto">
        <button
          v-for="bucket in buckets"
          :key="bucket"
          type="button"
          role="tab"
          :aria-selected="active === bucket"
          class="flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          :class="active === bucket ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="select(bucket)"
        >
          {{ t(`${TEXT}tabs.${TEXT_KEY[bucket]}`) }}
          <span class="text-xs text-muted-foreground tabular-nums">{{ pages[bucket].total }}</span>
        </button>
      </div>
    </div>

    <p v-if="bucketErrors[active]" role="alert" class="flex flex-wrap items-center gap-2 px-4 py-6 text-sm text-destructive md:px-6">
      <AlertCircle :size="15" aria-hidden="true" />
      {{ bucketErrors[active] }}
      <Button variant="outline" size="sm" type="button" @click="retry">{{ t('common.retry') }}</Button>
    </p>
    <!-- Rows stay up while they are read again, so a switch does not make the list blink. -->
    <ul v-else-if="page.items.length" class="divide-y divide-border" :aria-busy="bucketLoading[active]">
      <AudiobookshelfBookRow
        v-for="item in page.items"
        :key="item.absLibraryItemId"
        :item="item"
        :busy="actionId === item.absLibraryItemId"
        :locked="actionId !== null"
        @toggle="handleToggle(item, $event)"
        @sync="handleSync(item)"
        @confirm="handleConfirm(item)"
        @unlink="handleUnlink(item)"
        @link="handleLink(item, $event)"
      />
    </ul>
    <p v-else-if="bucketLoading[active] || rescanning" role="status" class="flex items-center gap-2 px-4 py-8 text-sm text-muted-foreground md:px-6">
      <Loader2 :size="15" class="animate-spin" aria-hidden="true" />
      {{ t(TEXT + (rescanning ? 'rescanning' : 'loading')) }}
    </p>
    <p v-else class="px-4 py-8 text-center text-sm text-muted-foreground md:px-6">{{ emptyText }}</p>

    <div
      v-if="pageCount > 1"
      class="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5 text-xs text-muted-foreground md:px-6"
    >
      <span class="tabular-nums">{{ t(`${TEXT}range`, range) }}</span>
      <div class="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          type="button"
          :disabled="page.page <= 0 || bucketLoading[active]"
          :aria-label="t(`${TEXT}previous`)"
          @click="turnPage(-1)"
        >
          <ChevronLeft :size="15" class="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <span class="tabular-nums">{{ t(`${TEXT}page`, { page: page.page + 1, pages: pageCount }) }}</span>
        <Button
          variant="outline"
          size="icon-sm"
          type="button"
          :disabled="page.page + 1 >= pageCount || bucketLoading[active]"
          :aria-label="t(`${TEXT}next`)"
          @click="turnPage(1)"
        >
          <ChevronRight :size="15" class="rtl:rotate-180" aria-hidden="true" />
        </Button>
      </div>
    </div>
  </section>
</template>
