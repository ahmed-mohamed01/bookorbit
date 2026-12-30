<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { Bookmark, BookOpen, Clock, WandSparkles } from '@lucide/vue'
import { useRouter } from 'vue-router'
import BookCardHoverPanel, { type CardDockAction } from '@/features/book/components/BookCardHoverPanel.vue'
import { useDiscoverSaveToggle } from '../composables/useDiscoverSaved'
import { discoverBookAction } from '../lib/discover-book-action'
import DiscoverSaveButton from './DiscoverSaveButton.vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverItem } from '@bookorbit/types'
import { useDiscoverSentimentLine } from '../composables/useDiscoverSentimentLine'
import { useDiscoverLabels, type CardRow } from '../composables/useDiscoverLabels'
import { isAwardWinner } from '../lib/discover-awards'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverCover from './DiscoverCover.vue'

const props = withDefaults(
  defineProps<{
    book?: DiscoverItem
    shape?: 'portrait' | 'row'
    eager?: boolean
    showReason?: boolean
    /** The row the card sits in, so its line leaves out what the row's heading already says. */
    row?: CardRow
    showSentiment?: boolean
    /** Winner or Nominee in place of the cover badge, where a year of an award or list is shown. */
    tag?: 'winner' | 'nominee' | null
    canRequest: boolean
    busy: boolean
    pending: string | null
  }>(),
  { shape: 'portrait' },
)
const emit = defineEmits<{ detail: [book: DiscoverItem, trigger: HTMLElement]; request: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText, cardReason } = useDiscoverLabels()
const authors = computed(() => (props.book ? authorsText(props.book.authors) : ''))
const winner = computed(() => !!props.book && (props.tag === undefined ? isAwardWinner(props.book) : props.tag === 'winner'))
const detailLabel = computed(() => {
  if (!props.book) return ''
  const label = t(winner.value ? 'recommendations.winnerDetails' : 'recommendations.bookDetails', { title: props.book.title })
  return props.book.read ? t('recommendations.picks.withRead', { label }) : label
})
const like = computed(() => (props.showReason && props.book ? cardReason(props.book, props.row) : null))

const sentiment = useDiscoverSentimentLine(() => (props.showSentiment ? props.book?.sentiment : undefined), t)

const coverButton = useTemplateRef<HTMLButtonElement>('coverButton')
const router = useRouter()
const { isSaved } = useDiscoverSaveToggle()
const action = computed(() => (props.book ? discoverBookAction(props.book, props.canRequest) : null))
const dock = computed<CardDockAction | null>(() => {
  const kind = action.value?.kind
  if (!kind) return null
  const label = kind === 'open' ? t('recommendations.open') : kind === 'requested' ? t('recommendations.requested') : t('bookRequests.search.request')
  return {
    label,
    icon: kind === 'open' ? BookOpen : kind === 'requested' ? Clock : WandSparkles,
    ariaLabel: `${label} ${props.book?.title ?? ''}`,
    progress: null,
    progressLabel: null,
    disabled: kind === 'requested' || (kind === 'request' && props.busy),
  }
})

function handlePrimary() {
  const primary = action.value
  if (primary?.kind === 'open') void router.push({ name: 'book-detail', params: { bookId: primary.bookId } })
  else if (primary?.kind === 'request' && props.book && !props.busy) handleRequest(props.book)
}

function handleQuickView() {
  if (props.book && coverButton.value) emit('detail', props.book, coverButton.value)
}
function handleDetail(event: MouseEvent) {
  if (props.book) emit('detail', props.book, event.currentTarget as HTMLElement)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}
</script>

<template>
  <article class="flex shrink-0 flex-col" :class="shape === 'portrait' ? 'w-[127px]' : 'w-[190px]'">
    <template v-if="book">
      <div class="mt-auto flex flex-1 items-end">
        <DiscoverCover
          :book="book"
          :shape="shape"
          natural
          :eager="eager"
          :winner="winner && tag === undefined"
          :read="book.read"
          class="group/cover w-full [&:has(:focus-visible)_[data-discover-cover-badge]]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:[&:hover_[data-discover-cover-badge]]:opacity-0"
        >
          <template #cover>
            <button
              ref="coverButton"
              type="button"
              class="absolute inset-0 size-full cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
              :data-discover-work="book.workKey"
              :aria-label="detailLabel"
              @click="handleDetail"
            />
            <span
              v-if="isSaved(book)"
              data-discover-saved-corner
              class="pointer-events-none absolute end-1.5 bottom-1.5 rounded bg-cover-chip p-1 text-cover-chip-foreground group-has-[:focus-visible]/cover:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:opacity-0"
              aria-hidden="true"
              ><Bookmark :size="12" class="fill-current"
            /></span>
            <div
              class="pointer-events-none absolute inset-0 @container flex flex-col justify-end opacity-0 transition-opacity motion-reduce:transition-none group-has-[:focus-visible]/cover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:opacity-100"
            >
              <div class="p-[clamp(6px,5cqi,12px)]">
                <BookCardHoverPanel
                  :action="dock"
                  :own-keys="[]"
                  :show-formats="false"
                  :title="book.title"
                  :author="authors"
                  :show-menu="false"
                  menu-label=""
                  class="group-has-[:focus-visible]/cover:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:pointer-events-auto"
                  @primary="handlePrimary"
                  @quick-view="handleQuickView"
                  @author="handleQuickView"
                >
                  <template #actions>
                    <DiscoverSaveButton
                      :item="book"
                      class="h-full! w-[calc(var(--dock-h)-4px)]! rounded-full! text-cover-chip-foreground! hover:bg-cover-chip!"
                    />
                  </template>
                </BookCardHoverPanel>
              </div>
            </div>
          </template>
        </DiscoverCover>
      </div>
      <p class="mt-2.5 truncate text-[13px] leading-[18px] font-semibold" :title="book.title">{{ book.title }}</p>
      <p class="min-h-[17px] truncate text-xs leading-[17px] text-muted-foreground" :title="authors">{{ authors }}</p>
      <p v-if="showReason" class="min-h-[17px] truncate text-xs leading-[17px] text-muted-foreground" :title="like ?? undefined">{{ like }}</p>
      <p
        v-if="tag !== undefined"
        data-discover-tag
        class="min-h-[17px] truncate text-xs leading-[17px] font-medium"
        :class="tag === 'winner' ? 'text-warning' : 'text-muted-foreground'"
      >
        {{ tag ? t(tag === 'winner' ? 'recommendations.winner' : 'recommendations.awards.nominee') : '' }}
      </p>
      <p v-if="showSentiment" class="min-h-[17px] truncate text-[11px] leading-[17px] text-muted-foreground" :title="sentiment ?? undefined">
        {{ sentiment }}
      </p>
      <DiscoverBookAction
        :book="book"
        :can-request="canRequest"
        :busy="busy"
        :submitting="pending === book.workKey"
        standalone
        class="mt-2 min-h-8 w-full [@media(pointer:coarse)]:min-h-11"
        @request="handleRequest"
      />
    </template>
    <template v-else>
      <span v-if="shape === 'row'" aria-hidden="true" data-discover-skeleton-slot class="relative block aspect-[5/6] w-full">
        <span data-discover-skeleton-frame class="absolute inset-x-[10%] bottom-0 block aspect-2/3 rounded-sm bg-muted" />
      </span>
      <span v-else aria-hidden="true" class="aspect-2/3 w-full rounded-sm bg-muted" />
      <span aria-hidden="true" class="mt-3 h-3 w-4/5 rounded bg-muted" />
      <span aria-hidden="true" class="mt-2 h-2.5 w-3/5 rounded bg-muted" />
      <span v-if="tag !== undefined" aria-hidden="true" class="mt-2 h-2.5 w-2/5 rounded bg-muted" />
    </template>
  </article>
</template>
