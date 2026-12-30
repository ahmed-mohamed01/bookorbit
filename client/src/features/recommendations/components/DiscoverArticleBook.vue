<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverArticleBook, TableDensity } from '@bookorbit/types'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverRequestButton from './DiscoverRequestButton.vue'

const props = defineProps<{
  entry: DiscoverArticleBook
  list: boolean
  density: TableDensity
  canRequest: boolean
  busy: boolean
  submitting: boolean
  requested: boolean
}>()
const emit = defineEmits<{ request: [entry: DiscoverArticleBook] }>()
const { t } = useI18n()
const cover = computed(() => ({ title: props.entry.title, authors: props.entry.author ? [props.entry.author] : [] }))
const densities: Record<TableDensity, string> = { compact: 'py-1', comfortable: 'py-2', roomy: 'py-3' }

function request() {
  emit('request', props.entry)
}
</script>

<template>
  <article
    data-discover-article-book
    class="flex min-w-0"
    :class="list ? ['items-center gap-2.5 border-b border-border/65', densities[density]] : 'flex-col justify-end'"
  >
    <DiscoverCover :book="cover" :shape="list ? 'square' : 'row'" :flat="list" :natural="!list" :class="list ? 'w-9' : 'w-full'" />
    <div class="min-w-0 flex-1" :class="list ? '' : 'mt-2.5 grow-0'">
      <p class="truncate text-[13px] leading-[18px] font-semibold" :title="entry.title">{{ entry.title }}</p>
      <p v-if="entry.author || !list" class="min-h-[17px] truncate text-xs leading-[17px] text-muted-foreground" :title="entry.author">
        {{ entry.author }}
      </p>
    </div>
    <DiscoverRequestButton
      v-if="canRequest && entry.author.length <= 255"
      :class="list ? 'w-[clamp(4.5rem,24vw,7rem)]' : 'mt-2 w-full'"
      :accessible-name="t(requested ? 'recommendations.requestedBook' : 'recommendations.requestBook', { title: entry.title })"
      :disabled="busy"
      :submitting="submitting"
      :requested="requested"
      @request="request"
    />
  </article>
</template>
