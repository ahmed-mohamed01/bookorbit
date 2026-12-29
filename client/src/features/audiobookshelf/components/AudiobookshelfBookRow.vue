<script setup lang="ts">
// One Audiobookshelf item: its own switch once matched, both sides compared while the match is in doubt.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertCircle, Check, ChevronDown, Link2, Loader2, RefreshCw, Unlink } from '@lucide/vue'
import type { AudiobookshelfBookState } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import { audiobookshelfCoverUrl } from '../api/audiobookshelf.api'
import AudiobookshelfBookPicker from './AudiobookshelfBookPicker.vue'
import AudiobookshelfCover from './AudiobookshelfCover.vue'

const TEXT = 'settings.integrations.audiobookshelf.books.'
const props = defineProps<{ item: AudiobookshelfBookState; busy: boolean; locked: boolean }>()
const emit = defineEmits<{ toggle: [on: boolean]; sync: []; confirm: []; unlink: []; link: [bookId: number] }>()
const { t } = useI18n()
const { coverUrl } = useCoverVersions()

const expanded = ref(false)
const picking = ref(false)

const matched = computed(() => props.item.bookId !== null && !props.item.needsReview)
const comparing = computed(() => props.item.bookId !== null && (props.item.needsReview || expanded.value))
const title = computed(() => props.item.absTitle || t(`${TEXT}untitled`))
const detailsId = computed(() => `abs-details-${props.item.absLibraryItemId}`)

// A folder match is an identity, not a score, so it shows no percentage.
const confidence = computed(() => {
  const { matchMethod, matchConfidence } = props.item
  if (matchMethod === 'path' || matchConfidence === null) return null
  return t(`${TEXT}confidence`, { percent: Math.round(matchConfidence <= 1 ? matchConfidence * 100 : matchConfidence) })
})
const matchedBy = computed(() => {
  const { matchMethod } = props.item
  if (!matchMethod) return null
  return joined([t(`${TEXT}matchedBy`, { method: t(`${TEXT}method.${matchMethod}`) }), confidence.value])
})
const synced = computed(() =>
  props.item.lastSyncedAt
    ? t(`${TEXT}syncedWhen`, { when: formatRelativeTimeFromNow(props.item.lastSyncedAt, { smallestUnit: 'minute' }) })
    : t(`${TEXT}neverSynced`),
)
const sides = computed(() => [
  {
    key: 'abs',
    heading: t(`${TEXT}absSide`),
    cover: audiobookshelfCoverUrl(props.item.absLibraryItemId),
    title: title.value,
    author: props.item.absAuthorName,
    meta: joined([props.item.absLibraryName, props.item.absSeriesName]),
    path: props.item.absPath,
  },
  {
    key: 'book',
    heading: t(`${TEXT}bookSide`),
    cover: props.item.bookId === null ? '' : coverUrl(props.item.bookId, 'thumbnail', undefined, 'audio'),
    title: props.item.bookTitle ?? t(`${TEXT}untitled`),
    author: props.item.bookAuthorName,
    meta: joined([props.item.bookLibraryName, props.item.bookSeriesName]),
    path: props.item.bookFolderPath,
  },
])

function joined(parts: (string | null)[]): string {
  return parts.filter(Boolean).join(' · ')
}

function toggleDetails(): void {
  expanded.value = !expanded.value
}

function togglePicker(): void {
  picking.value = !picking.value
}

function handleToggle(on: boolean): void {
  emit('toggle', on)
}

function handleSync(): void {
  emit('sync')
}

function handleConfirm(): void {
  emit('confirm')
}

function handleUnlink(): void {
  emit('unlink')
}

function handlePick(bookId: number): void {
  emit('link', bookId)
}
</script>

<template>
  <li class="space-y-3 px-4 py-3 md:px-6" :data-item="item.absLibraryItemId">
    <div v-if="!item.needsReview" class="flex items-center gap-3">
      <AudiobookshelfCover :src="audiobookshelfCoverUrl(item.absLibraryItemId)" />
      <div class="min-w-0 flex-1">
        <RouterLink
          v-if="item.bookId !== null"
          :to="{ name: 'book-detail', params: { bookId: item.bookId } }"
          class="line-clamp-2 text-sm font-medium text-foreground hover:underline"
          >{{ title }}</RouterLink
        >
        <p v-else class="line-clamp-2 text-sm font-medium text-foreground">{{ title }}</p>
        <p class="truncate text-xs text-muted-foreground">{{ item.absAuthorName ?? t(`${TEXT}unknownAuthor`) }}</p>
        <p v-if="matched" class="truncate text-xs text-muted-foreground" data-testid="abs-synced">{{ synced }}</p>
        <p v-else-if="item.absPath" :title="item.absPath" class="truncate font-mono text-[11px] text-muted-foreground" data-testid="abs-item-path">
          {{ item.absPath }}
        </p>
      </div>
      <div v-if="matched" class="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          class="hidden @min-[36rem]:inline-flex"
          :disabled="locked"
          :title="t(`${TEXT}syncOnce`, { title })"
          :aria-label="t(`${TEXT}syncOnce`, { title })"
          data-testid="abs-sync-once"
          @click="handleSync"
        >
          <Loader2 v-if="busy" :size="15" class="animate-spin" aria-hidden="true" />
          <RefreshCw v-else :size="15" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          :aria-expanded="expanded"
          :aria-controls="detailsId"
          :aria-label="t(`${TEXT}details`, { title })"
          data-testid="abs-details"
          @click="toggleDetails"
        >
          <ChevronDown :size="16" class="transition-transform" :class="{ 'rotate-180': expanded }" aria-hidden="true" />
        </Button>
        <ToggleSwitch
          class="ms-2"
          :model-value="item.syncOn"
          :disabled="locked"
          :aria-label="t(`${TEXT}syncSwitch`, { title })"
          data-testid="abs-book-switch"
          @update:model-value="handleToggle"
        />
      </div>
      <Button v-else variant="outline" size="sm" type="button" :disabled="locked" :aria-expanded="picking" @click="togglePicker">
        <Loader2 v-if="busy" :size="13" class="animate-spin" aria-hidden="true" />
        <Link2 v-else :size="13" aria-hidden="true" />
        {{ t(`${TEXT}link`) }}
      </Button>
    </div>

    <p v-if="item.matchError || (matched && item.syncError)" class="flex items-start gap-1.5 text-xs text-destructive">
      <AlertCircle :size="14" class="mt-px shrink-0" aria-hidden="true" />
      <span class="min-w-0 break-words">{{ item.matchError ?? t(`${TEXT}lastError`, { error: item.syncError }) }}</span>
    </p>

    <div v-if="comparing" :id="detailsId" class="space-y-3">
      <div class="grid gap-3 @min-[40rem]:grid-cols-2">
        <div v-for="side in sides" :key="side.key" class="flex min-w-0 gap-3 rounded-md border border-border bg-background p-3" :data-side="side.key">
          <AudiobookshelfCover :src="side.cover" />
          <div class="min-w-0 flex-1">
            <p class="text-[11px] font-medium text-muted-foreground">{{ side.heading }}</p>
            <p class="text-sm font-medium text-foreground">{{ side.title }}</p>
            <p class="text-xs text-muted-foreground">{{ side.author ?? t(`${TEXT}unknownAuthor`) }}</p>
            <p v-if="side.meta" class="text-xs text-muted-foreground" :data-testid="`abs-${side.key}-meta`">{{ side.meta }}</p>
            <p v-if="side.path" class="mt-1 font-mono text-[11px] break-all text-muted-foreground" :data-testid="`abs-${side.key}-path`">
              {{ side.path }}
            </p>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Button v-if="item.needsReview" size="sm" type="button" :disabled="locked" data-testid="abs-confirm" @click="handleConfirm">
          <Loader2 v-if="busy" :size="13" class="animate-spin" aria-hidden="true" />
          <Check v-else :size="13" aria-hidden="true" />
          {{ t(`${TEXT}confirm`) }}
        </Button>
        <!-- On a phone the row has no room for this one, so it moves in here. -->
        <Button v-else variant="outline" size="sm" type="button" class="@min-[36rem]:hidden" :disabled="locked" @click="handleSync">
          <Loader2 v-if="busy" :size="13" class="animate-spin" aria-hidden="true" />
          <RefreshCw v-else :size="13" aria-hidden="true" />
          {{ t(`${TEXT}syncOnceShort`) }}
        </Button>
        <Button variant="outline" size="sm" type="button" :disabled="locked" :aria-expanded="picking" @click="togglePicker">
          <Link2 :size="13" aria-hidden="true" />
          {{ t(`${TEXT}change`) }}
        </Button>
        <Button variant="ghost" size="sm" type="button" :disabled="locked" data-testid="abs-unlink" @click="handleUnlink">
          <Unlink :size="13" aria-hidden="true" />
          {{ t(`${TEXT}unlink`) }}
        </Button>
        <p v-if="matchedBy" class="text-xs text-muted-foreground" data-testid="abs-matched-by">{{ matchedBy }}</p>
      </div>
    </div>

    <AudiobookshelfBookPicker
      v-if="picking && (comparing || !matched)"
      :item-id="item.absLibraryItemId"
      :disabled="locked"
      @pick="handlePick"
      @cancel="togglePicker"
    />
  </li>
</template>
