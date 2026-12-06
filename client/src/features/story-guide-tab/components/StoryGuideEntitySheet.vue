<script setup lang="ts">
import { X } from '@lucide/vue'
import { DialogClose, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import StoryGuideEntityDetail from './StoryGuideEntityDetail.vue'
import StoryGuideEntityMeta from './StoryGuideEntityMeta.vue'
import type { EntityView, StoryGuideView } from '../lib/story-guide-view'

defineProps<{ entity: EntityView | undefined; view: StoryGuideView }>()
const emit = defineEmits<{ open: [key: string]; close: [] }>()
const { t } = useI18n()

function handleOpenChange(open: boolean) {
  if (!open) emit('close')
}

function openEntry(key: string) {
  emit('open', key)
}
</script>

<template>
  <DialogRoot :open="!!entity" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
      <DialogContent
        v-if="entity"
        :aria-describedby="undefined"
        class="fixed inset-y-0 end-0 z-50 flex w-full flex-col border-border bg-card shadow-2xl sm:max-w-md sm:border-s"
      >
        <header class="flex items-start justify-between gap-3 border-b border-border p-4 pt-[max(1rem,env(safe-area-inset-top))]">
          <div class="min-w-0">
            <DialogTitle class="text-lg font-semibold break-words">{{ entity.name }}</DialogTitle>
            <StoryGuideEntityMeta :entity="entity" :view="view" />
          </div>
          <DialogClose class="rounded-md p-1.5 hover:bg-muted" :aria-label="t('book.detail.storyGuideTab.close')">
            <X class="size-4" aria-hidden="true" />
          </DialogClose>
        </header>
        <StoryGuideEntityDetail :key="entity.key" :entity="entity" :view="view" @open="openEntry" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
