<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, ChevronLeft, List, Sparkles, X } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardIcon } from '../lib/discover-award-icons'
import { shelfAwardId } from '../lib/discover-awards'
import DiscoverRowList from './DiscoverRowList.vue'
import DiscoverBookDetails from './DiscoverBookDetails.vue'

const props = defineProps<{
  section: DiscoverSection | null
  detail: DiscoverItem | null
  fromRow: boolean
  canRequest: boolean
  busy: boolean
  pending: string | null
  progressLabel: string
  total?: number
}>()
const emit = defineEmits<{
  close: []
  restoreFocus: []
  request: [book: DiscoverItem]
  requestAll: [trigger: HTMLElement | null]
  dismiss: [book: DiscoverItem]
  detail: [book: DiscoverItem]
  back: []
  awardLink: []
}>()
const { t } = useI18n()
const { sectionTitle, sourceDescription } = useDiscoverLabels()
const title = computed(() => (props.section ? sectionTitle(props.section) : ''))
const source = computed(() => (props.section ? sourceDescription(props.section) : ''))
const open = computed(() => Boolean(props.section && (props.detail || props.fromRow)))
const heading = useTemplateRef<HTMLElement>('heading')
const icon = computed(() =>
  props.section?.kind === 'for_you'
    ? Sparkles
    : props.section?.kind === 'award'
      ? awardIcon(shelfAwardId(props.section.id))
      : props.section?.kind === 'list'
        ? List
        : BookOpen,
)
let rowTrigger: HTMLElement | null = null

function handleOpenChange(value: boolean) {
  if (!value) emit('close')
}

function handleOpenFocus(event: Event) {
  event.preventDefault()
  focusTitle()
}

function focusTitle() {
  heading.value?.closest('[role="dialog"]')?.querySelector<HTMLElement>('h2')?.focus()
}

function handleRestoreFocus(event: Event) {
  event.preventDefault()
  emit('restoreFocus')
}

function handleBack() {
  emit('back')
}

function handleEscape(event: Event) {
  if (!props.detail || !props.fromRow) return
  event.preventDefault()
  handleBack()
}

function handleDetail(book: DiscoverItem, trigger: HTMLElement) {
  rowTrigger = trigger
  emit('detail', book)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleRequestAll() {
  emit('requestAll', document.activeElement instanceof HTMLElement ? document.activeElement : null)
}

function handleDismiss(book: DiscoverItem) {
  emit('dismiss', book)
}

function handleAwardLink() {
  emit('awardLink')
}

watch(
  () => props.detail?.workKey,
  async (key, previous) => {
    await nextTick()
    if (!open.value) return
    if (!key && previous && rowTrigger?.isConnected) rowTrigger.focus()
    else focusTitle()
  },
)
watch(open, (value) => {
  if (!value) rowTrigger = null
})
</script>

<template>
  <Sheet :open="open" @update:open="handleOpenChange">
    <SheetContent
      hide-close
      class="w-full gap-0 overflow-hidden outline-none sm:max-w-xl motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none motion-reduce:transition-none"
      @open-auto-focus="handleOpenFocus"
      @close-auto-focus="handleRestoreFocus"
      @escape-key-down="handleEscape"
    >
      <template v-if="section">
        <header
          ref="heading"
          tabindex="-1"
          class="flex shrink-0 items-start gap-3 px-5 outline-none"
          :class="detail ? 'items-center border-b border-border py-3' : 'pt-4 pb-1'"
        >
          <template v-if="detail">
            <button
              v-if="fromRow"
              type="button"
              class="inline-flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-start text-[13px] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
              :aria-label="t('discover.backToShelf', { shelf: title })"
              @click="handleBack"
            >
              <ChevronLeft :size="15" class="shrink-0 rtl:rotate-180" aria-hidden="true" />
              <span class="truncate">{{ title }}</span>
            </button>
            <span v-else class="flex-1 text-[13px] text-muted-foreground">{{ t('discover.bookDetailsPanel') }}</span>
          </template>
          <template v-else>
            <span class="grid size-9 shrink-0 place-items-center rounded-[9px] border border-primary/30 bg-primary/12 text-primary">
              <component :is="icon" :size="17" aria-hidden="true" />
            </span>
            <div class="min-w-0 flex-1 pt-0.5">
              <SheetTitle tabindex="-1" class="outline-none text-[17px] leading-[22px] font-bold wrap-anywhere tracking-tight">{{
                title
              }}</SheetTitle>
              <SheetDescription :class="source ? 'text-[13px] wrap-anywhere' : 'sr-only'">
                {{ source || t('discover.shelfPanel') }}
              </SheetDescription>
            </div>
          </template>
          <SheetDescription v-if="detail" class="sr-only">{{ t('discover.bookDetailsPanel') }}</SheetDescription>
          <SheetClose
            class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:size-11"
            :aria-label="t('common.close')"
          >
            <X :size="16" aria-hidden="true" />
          </SheetClose>
        </header>
        <p role="status" class="shrink-0 px-5 py-2 text-sm text-muted-foreground" :class="{ 'sr-only': !progressLabel }">{{ progressLabel }}</p>
        <DiscoverRowList
          v-if="fromRow"
          v-show="!detail"
          :key="section.id"
          :section="section"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          :total="total"
          @detail="handleDetail"
          @request="handleRequest"
          @request-all="handleRequestAll"
        />
        <DiscoverBookDetails
          v-if="detail"
          :book="detail"
          :section="section"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          @request="handleRequest"
          @dismiss="handleDismiss"
          @award-link="handleAwardLink"
        />
      </template>
    </SheetContent>
  </Sheet>
</template>
