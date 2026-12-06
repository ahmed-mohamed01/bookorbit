<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { entityKindColor, entityKindIcon } from '../lib/entity-kind-icon'
import type { EntityView, StoryGuideView } from '../lib/story-guide-view'

defineProps<{ entity: EntityView; view: StoryGuideView }>()
const { t } = useI18n()
</script>

<template>
  <p class="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
    <span class="inline-flex items-center gap-1"
      ><component :is="entityKindIcon(entity.kind)" class="size-3 shrink-0" :class="entityKindColor(entity.kind)" aria-hidden="true" />{{
        t(`book.detail.storyGuideTab.kinds.${entity.kind}`, t('book.detail.storyGuideTab.kinds.term'))
      }}</span
    >
    <span>{{ t(`book.detail.storyGuideTab.importance.${entity.importance}`) }}</span>
    <span>{{ t('book.detail.storyGuideTab.since', { chapter: view.chapterTitle(entity.firstSeen) }) }}</span>
  </p>
</template>
