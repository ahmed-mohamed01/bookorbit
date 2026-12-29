<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ArrowUp } from '@lucide/vue'
import type { DiscoverRedditComment } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import DiscoverClampedText from './DiscoverClampedText.vue'

defineProps<{ comment: DiscoverRedditComment }>()
const { t } = useI18n()
</script>

<template>
  <div class="rounded-md bg-muted/60 px-3 py-2" data-reddit-comment>
    <DiscoverClampedText :text="comment.text.trim()" :lines="5" :of="t('recommendations.opinions.thisComment')">
      <span class="inline-flex items-center gap-0.5" :aria-label="t('recommendations.opinions.upvotes', { count: comment.score })" role="img">
        <ArrowUp :size="12" aria-hidden="true" />{{ formatNumber(comment.score) }}
      </span>
    </DiscoverClampedText>
  </div>
</template>
