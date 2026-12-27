<script setup lang="ts">
import { useRouter } from 'vue-router'
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { EllipsisVertical } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import { formatDate } from '@/i18n/formatters'
import { useDiscoverHidden } from '../composables/useDiscoverHidden'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverPager from './DiscoverPager.vue'

defineProps<{ showSettings?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const router = useRouter()

function openSettings() {
  void router.push({ name: 'settings-discovery' })
}
const { authorsText } = useDiscoverLabels()
const { kind, books, mutes, loading, error, pending, open, close, load, setPage, remove } = useDiscoverHidden(handleChange)
const trigger = useTemplateRef('trigger')
const title = computed(() => t(kind.value === 'books' ? 'recommendations.hidden.books' : 'recommendations.hidden.mutes'))

function openBooks() {
  open('books')
}

function openMutes() {
  open('mutes')
}

function handleOpen(value: boolean) {
  if (!value) close()
}

function handleChange() {
  emit('changed')
}

defineExpose({ openBooks, openMutes, openSettings })

function restoreFocus(event: Event) {
  event.preventDefault()
  trigger.value?.focus()
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        ref="trigger"
        type="button"
        class="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input text-muted-foreground max-md:hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:size-11"
        :aria-label="t('recommendations.hidden.more')"
      >
        <EllipsisVertical :size="16" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem @select="openBooks">{{ t('recommendations.hidden.books') }}</DropdownMenuItem>
      <DropdownMenuItem @select="openMutes">{{ t('recommendations.hidden.mutes') }}</DropdownMenuItem>
      <DropdownMenuItem v-if="showSettings" @select="openSettings">{{ t('recommendations.v14.settings') }}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
  <Sheet :open="kind !== null" @update:open="handleOpen">
    <SheetContent class="w-full sm:max-w-md" @close-auto-focus="restoreFocus">
      <SheetHeader class="pe-12">
        <SheetTitle>{{ title }}</SheetTitle>
        <SheetDescription class="sr-only">{{ title }}</SheetDescription>
      </SheetHeader>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-4" :aria-busy="loading">
        <LoadErrorPanel v-if="error" :message="t('recommendations.loadError')" @retry="load" />
        <p v-else-if="loading && !books && !mutes.length" role="status" class="text-sm text-muted-foreground">{{ t('recommendations.loading') }}</p>
        <template v-else-if="kind === 'books' && books">
          <p v-if="!books.books.length" class="py-4 text-sm text-muted-foreground">{{ t('recommendations.hidden.noBooks') }}</p>
          <ul v-else class="divide-y divide-border">
            <li v-for="book in books.books" :key="book.workKey" class="flex items-center gap-3 py-3">
              <DiscoverCover :book="book" :square="false" class="w-10" flat local />
              <div class="min-w-0 flex-1">
                <p class="break-words text-sm font-semibold">{{ book.title }}</p>
                <p class="break-words text-xs text-muted-foreground">{{ authorsText(book.authors) }}</p>
                <time :datetime="book.hiddenAt" class="text-xs text-muted-foreground">{{ formatDate(new Date(book.hiddenAt)) }}</time>
              </div>
              <Button
                variant="outline"
                class="min-h-11 shrink-0"
                :disabled="pending || loading"
                :aria-label="t('recommendations.hidden.unhideBook', { title: book.title })"
                @click="remove(book.workKey)"
                >{{ t('recommendations.hidden.unhide') }}</Button
              >
            </li>
          </ul>
          <DiscoverPager :page="books.page" :page-count="books.pageCount" @page="setPage" />
        </template>
        <template v-else-if="kind === 'mutes'">
          <p v-if="!mutes.length" class="py-4 text-sm text-muted-foreground">{{ t('recommendations.hidden.noMutes') }}</p>
          <ul v-else class="divide-y divide-border">
            <li v-for="mute in mutes" :key="`${mute.kind}:${mute.name}`" class="flex items-center gap-3 py-3">
              <div class="min-w-0 flex-1">
                <p class="break-words text-sm font-semibold">{{ mute.name }}</p>
                <p class="text-xs text-muted-foreground">{{ t(`recommendations.hidden.${mute.kind}`) }}</p>
              </div>
              <Button
                variant="outline"
                class="min-h-11 shrink-0"
                :disabled="pending || loading"
                :aria-label="t('recommendations.hidden.unmuteName', { name: mute.name })"
                @click="remove(mute)"
                >{{ t('recommendations.hidden.unmute') }}</Button
              >
            </li>
          </ul>
        </template>
      </div>
    </SheetContent>
  </Sheet>
</template>
