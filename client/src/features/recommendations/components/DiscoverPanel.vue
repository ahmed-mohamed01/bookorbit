<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, X } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { Sheet, SheetClose, SheetContent, SheetDescription } from '@/components/ui/sheet'
import { currentBook, useDiscoverSession } from '../composables/discover-session'
import DiscoverBookDetails from './DiscoverBookDetails.vue'

const props = defineProps<{
  section: DiscoverSection | null
  detail: DiscoverItem | null
  canRequest: boolean
  busy: boolean
  pending: string | null
}>()
const emit = defineEmits<{
  close: []
  restoreFocus: []
  request: [book: DiscoverItem]
  dismiss: [book: DiscoverItem]
  awardLink: []
}>()
const { t } = useI18n()
const open = computed(() => Boolean(props.section && props.detail))
const heading = useTemplateRef<HTMLElement>('heading')
const session = useDiscoverSession()
// Books opened from inside the panel ("Its readers also liked"), over the one it was opened for.
const trail = shallowRef<DiscoverItem[]>([])
const pages = computed(() => {
  const { section, detail } = props
  if (!section || !detail) return []
  // Matched as list books are, so they get a list's cover shape.
  const opened = trail.value.map((book) => ({
    book: currentBook(session.value, book),
    section: { id: section.id, title: section.title, kind: 'list', items: [book] } satisfies DiscoverSection,
  }))
  return [{ book: detail, section }, ...opened]
})
const shownKey = computed(() => pages.value.at(-1)?.book.workKey)

function handleOpenChange(value: boolean) {
  if (!value) emit('close')
}

function handleOpenFocus(event: Event) {
  event.preventDefault()
  focusTitle()
}

function focusTitle() {
  heading.value?.closest('[role="dialog"]')?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
}

function handleRestoreFocus(event: Event) {
  event.preventDefault()
  emit('restoreFocus')
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleDismiss(book: DiscoverItem) {
  emit('dismiss', book)
}

function openBook(book: DiscoverItem) {
  const at = pages.value.findIndex((page) => page.book.workKey === book.workKey)
  // Already underneath: go back to it rather than open it twice.
  trail.value = at < 0 ? [...trail.value, book] : trail.value.slice(0, at)
}

function goBack() {
  trail.value = trail.value.slice(0, -1)
}

function handleAwardLink() {
  emit('awardLink')
}

watch(
  () => props.detail?.workKey,
  () => {
    trail.value = []
  },
)
watch(shownKey, async () => {
  await nextTick()
  if (open.value) focusTitle()
})
</script>

<template>
  <Sheet :open="open" @update:open="handleOpenChange">
    <SheetContent
      hide-close
      class="w-full gap-0 overflow-hidden outline-none sm:max-w-xl motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none motion-reduce:transition-none"
      @open-auto-focus="handleOpenFocus"
      @close-auto-focus="handleRestoreFocus"
    >
      <template v-if="section">
        <header ref="heading" tabindex="-1" class="flex items-center justify-end gap-3 border-b border-border px-5 py-3 outline-none">
          <SheetDescription class="sr-only">{{ t('recommendations.bookDetailsPanel') }}</SheetDescription>
          <button
            v-if="trail.length"
            type="button"
            class="-ms-2 me-auto inline-flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
            :aria-label="t('recommendations.panelBackTo', { title: pages.at(-2)?.book.title ?? '' })"
            @click="goBack"
          >
            <ArrowLeft :size="16" class="shrink-0" aria-hidden="true" /><span class="truncate">{{ pages.at(-2)?.book.title }}</span>
          </button>
          <SheetClose
            class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:size-11"
            :aria-label="t('common.close')"
          >
            <X :size="16" aria-hidden="true" />
          </SheetClose>
        </header>
        <DiscoverBookDetails
          v-for="(page, index) in pages"
          :key="index"
          :book="page.book"
          :section="page.section"
          :covered="index < pages.length - 1"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          @request="handleRequest"
          @dismiss="handleDismiss"
          @award-link="handleAwardLink"
          @open="openBook"
        />
      </template>
    </SheetContent>
  </Sheet>
</template>
