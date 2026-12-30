<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, MessageSquare, Sparkles } from '@lucide/vue'
import type { DiscoverItem, DiscoverReddit, DiscoverRedditThread } from '@bookorbit/types'
import { useExpandable } from '../composables/useExpandable'
import DiscoverAlsoLiked from './DiscoverAlsoLiked.vue'
import DiscoverMoreButton from './DiscoverMoreButton.vue'
import DiscoverRedditComment from './DiscoverRedditComment.vue'
import DiscoverSiteLink from './DiscoverSiteLink.vue'

const props = defineProps<{
  reddit: DiscoverReddit & { commentCount: number }
  /** The summary is being written: its three lines are held. */
  pending: boolean
}>()
const emit = defineEmits<{ open: [book: DiscoverItem] }>()
const { t } = useI18n()
const { open, toggle } = useExpandable()
const id = useId()
// Kept while the card is closed and opened again.
const openThreads = shallowRef<ReadonlySet<string>>(new Set())

const comments = (count: number) => t('recommendations.opinions.commentCount', { count })
const foot = computed(() => {
  const { commentCount, threads } = props.reddit
  if (!threads.length) return comments(commentCount)
  return t('recommendations.opinions.commentsInThreads', {
    comments: comments(commentCount),
    threads: t('recommendations.opinions.threadCount', { count: threads.length }),
  })
})
const threadsHeading = computed(() => {
  const { threads } = props.reddit
  const recommended = threads.some(({ lean }) => lean === 'recommend') && threads.every(({ lean }) => lean !== 'neutral')
  return t(recommended ? 'recommendations.opinions.recommendedIn' : 'recommendations.opinions.mentionedIn')
})

function threadMeta({ subreddit, score, comments: list }: DiscoverRedditThread) {
  return [`r/${subreddit.replace(/^r\//i, '')}`, t('recommendations.opinions.upvotes', { count: score }), comments(list.length)].join(' · ')
}

function toggleThread(key: string) {
  const next = new Set(openThreads.value)
  if (!next.delete(key)) next.add(key)
  openThreads.value = next
}

function openBook(book: DiscoverItem) {
  emit('open', book)
}
</script>

<template>
  <article ref="card" class="space-y-2 rounded-lg border border-border bg-card px-3.5 py-3" data-reddit>
    <div class="flex items-center justify-between gap-3">
      <h4 class="inline-flex items-center gap-2 text-[15px] leading-snug font-bold">
        <MessageSquare :size="16" class="shrink-0 text-primary" aria-hidden="true" />{{ t('recommendations.opinions.sources.reddit') }}
      </h4>
      <span v-if="reddit.summary || pending" class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Sparkles :size="13" aria-hidden="true" />{{ t('recommendations.opinions.summaryHeading') }}
      </span>
    </div>
    <p v-if="reddit.summary" data-clamp class="text-sm leading-normal wrap-anywhere" :class="open ? '' : 'line-clamp-3'" v-text="reddit.summary" />
    <div v-else-if="pending" class="h-[3.9375rem] space-y-2.5 pt-1.5" aria-hidden="true">
      <span class="block h-2.5 rounded-xs bg-muted" /><span class="block h-2.5 rounded-xs bg-muted" /><span
        class="block h-2.5 w-2/3 rounded-xs bg-muted"
      />
    </div>
    <template v-if="open">
      <section v-if="reddit.threads.length" class="pt-1">
        <h5 class="pb-1 text-[13px] font-semibold">{{ threadsHeading }}</h5>
        <div v-for="thread in reddit.threads" :key="thread.id" class="border-t border-border" data-reddit-thread>
          <button
            type="button"
            class="flex min-h-13 w-full cursor-pointer items-center justify-between gap-3 rounded-sm py-2 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :aria-expanded="openThreads.has(thread.id)"
            :aria-controls="`${id}-${thread.id}`"
            @click="toggleThread(thread.id)"
          >
            <span class="min-w-0 wrap-anywhere">
              <span class="block text-sm leading-snug font-medium">{{ thread.title }}</span>
              <span class="block text-xs leading-normal text-muted-foreground">
                <span v-if="thread.lean === 'warn'" data-warn class="font-semibold text-warning">{{ t('recommendations.opinions.warns') }} · </span
                >{{ threadMeta(thread) }}
              </span>
            </span>
            <ChevronDown :size="16" class="shrink-0 text-muted-foreground" :class="{ 'rotate-180': openThreads.has(thread.id) }" aria-hidden="true" />
          </button>
          <div v-if="openThreads.has(thread.id)" :id="`${id}-${thread.id}`" class="space-y-2 pb-3">
            <DiscoverRedditComment v-for="comment in thread.comments" :key="comment.id" :comment="comment" />
            <div class="pt-2">
              <DiscoverSiteLink :href="thread.url">{{ t('recommendations.opinions.openThread') }}</DiscoverSiteLink>
            </div>
          </div>
        </div>
      </section>
      <section v-if="reddit.otherComments.length" class="space-y-2 pt-1">
        <h5 class="text-[13px] font-semibold">
          {{ t(reddit.threads.length ? 'recommendations.opinions.otherComments' : 'recommendations.opinions.whatTheySay') }}
        </h5>
        <DiscoverRedditComment v-for="comment in reddit.otherComments" :key="comment.id" :comment="comment" />
      </section>
      <section v-if="reddit.alsoLiked.length" class="space-y-2 pt-1">
        <h5 class="text-[13px] font-semibold">{{ t('recommendations.opinions.alsoLiked') }}</h5>
        <DiscoverAlsoLiked :books="reddit.alsoLiked" @open="openBook" />
      </section>
    </template>
    <div class="flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground">
      <span class="min-w-0">{{ foot }}</span>
      <DiscoverMoreButton :open="open" :of="t('recommendations.opinions.redditSays')" @toggle="toggle" />
    </div>
  </article>
</template>
