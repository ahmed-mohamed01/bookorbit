<script setup lang="ts">
import { Ellipsis } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { storyGuideActionLabel } from '@/features/story-guide/lib/story-guide-copy'
import type { StoryGuideAction } from '@/features/story-guide/lib/story-guide-presentation'

defineProps<{ actions: readonly StoryGuideAction[]; pending: boolean }>()
const emit = defineEmits<{ request: [action: StoryGuideAction] }>()
const { t } = useI18n()

function request(action: StoryGuideAction) {
  emit('request', action)
}
</script>

<template>
  <DropdownMenu v-if="actions.length">
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        data-testid="story-guide-tab-menu"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-input bg-background hover:bg-muted @[47.5rem]/book-detail:order-last"
        :aria-label="t('book.detail.storyGuide.menu')"
        :disabled="pending"
      >
        <Ellipsis class="size-4" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem v-for="action in actions" :key="action" :data-action="action" @select="request(action)">{{
        storyGuideActionLabel(action)
      }}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
