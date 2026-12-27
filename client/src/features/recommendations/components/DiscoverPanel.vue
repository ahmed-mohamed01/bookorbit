<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { Sheet, SheetClose, SheetContent, SheetDescription } from '@/components/ui/sheet'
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

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleDismiss(book: DiscoverItem) {
  emit('dismiss', book)
}

function handleAwardLink() {
  emit('awardLink')
}

watch(
  () => props.detail?.workKey,
  async () => {
    await nextTick()
    if (open.value) focusTitle()
  },
)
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
          <SheetClose
            class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:size-11"
            :aria-label="t('common.close')"
          >
            <X :size="16" aria-hidden="true" />
          </SheetClose>
        </header>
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
