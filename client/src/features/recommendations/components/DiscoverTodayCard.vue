<script setup lang="ts">
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverItem } from '@bookorbit/types'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { cardDescription } from '../lib/discover-description'
import DiscoverActions from './DiscoverActions.vue'
import DiscoverBackdrop from './DiscoverBackdrop.vue'
import DiscoverCover from './DiscoverCover.vue'

// No book while the page loads: the card keeps its final size so nothing below it moves.
const props = defineProps<{ book?: DiscoverItem | null; listTitle?: string; canRequest: boolean; busy: boolean; pending: string | null }>()
const emit = defineEmits<{ detail: [book: DiscoverItem, trigger: HTMLElement]; request: [book: DiscoverItem]; dismiss: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText, cardReason, collectionLink } = useDiscoverLabels()
const headingId = useId()
const authors = computed(() => (props.book ? authorsText(props.book.authors) : ''))
const reason = computed(() => (props.book ? cardReason(props.book) : null))
const link = computed(() => (props.book ? collectionLink(props.book) : null))
const description = computed(() => cardDescription(props.book?.description))
function handleDetail(event: MouseEvent) {
  if (props.book) emit('detail', props.book, event.currentTarget as HTMLElement)
}

function handleAction(book: DiscoverItem) {
  emit('request', book)
}

function handleDismiss() {
  if (props.book) emit('dismiss', props.book)
}
</script>

<template>
  <section
    :aria-labelledby="book ? headingId : undefined"
    :aria-busy="book ? undefined : true"
    :data-discover-shelf="book ? 'today' : undefined"
    data-discover-today
    class="min-w-0"
  >
    <!-- Phone: the actions span the card under the cover. Wider: they sit in the text column at their own size. -->
    <DiscoverBackdrop
      :cover-url="book?.coverUrl"
      class="grid h-64 grid-cols-[100px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-x-3 gap-y-3 p-[18px] min-[700px]:gap-x-[18px] min-[700px]:h-64 min-[700px]:grid-cols-[8rem_minmax(0,1fr)]"
    >
      <div class="contents">
        <button
          v-if="book"
          type="button"
          class="w-full cursor-pointer self-start rounded-sm min-[700px]:row-span-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :data-discover-work="book.workKey"
          :aria-label="t('recommendations.bookDetails', { title: book.title })"
          @click="handleDetail"
        >
          <DiscoverCover :book="book" :shape="book.audibleId ? 'square' : 'portrait'" natural eager :read="book.read" />
        </button>
        <span v-else aria-hidden="true" class="aspect-2/3 w-full self-start rounded-sm bg-cover-chip-foreground/15 min-[700px]:row-span-2" />
        <div class="flex min-h-0 min-w-0 max-w-[100ch] flex-col gap-1 overflow-hidden [&>*]:shrink-0">
          <p class="text-[11px] font-bold tracking-[0.08em] text-cover-chip-muted-foreground uppercase">
            {{ t(listTitle ? 'recommendations.v14.todayLists' : 'recommendations.feed.today') }}
          </p>
          <template v-if="book">
            <h2 :id="headingId" class="line-clamp-2 text-lg leading-tight font-bold">
              <button
                type="button"
                class="cursor-pointer rounded-sm text-start hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                @click="handleDetail"
              >
                {{ book.title }}
              </button>
            </h2>
            <p v-if="authors" class="truncate text-[13px] text-cover-chip-muted-foreground" :title="authors">{{ authors }}</p>
            <p v-if="listTitle" class="truncate text-[13px]">{{ t('recommendations.v14.fromList', { title: listTitle }) }}</p>
            <p v-else-if="reason" class="line-clamp-2 text-[13px] leading-snug">{{ reason }}</p>
            <RouterLink
              v-if="link && !listTitle"
              :to="link.to"
              data-discover-link
              class="inline-flex min-h-6 max-w-full items-center self-start rounded-sm text-xs font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span class="truncate">{{ link.label }}</span>
            </RouterLink>
            <p
              v-if="description"
              data-discover-today-description
              class="mt-1 line-clamp-2 min-h-0 shrink! text-[13px] leading-snug text-cover-chip-muted-foreground"
            >
              {{ description }}
            </p>
          </template>
          <template v-else>
            <span aria-hidden="true" class="mt-1 h-4 w-4/5 rounded bg-cover-chip-foreground/15" />
            <span aria-hidden="true" class="mt-1 h-3 w-1/2 rounded bg-cover-chip-foreground/15" />
            <span aria-hidden="true" class="mt-2 h-3 w-full rounded bg-cover-chip-foreground/15" />
          </template>
        </div>
      </div>
      <div class="col-span-2 min-[700px]:col-span-1 min-[700px]:col-start-2">
        <DiscoverActions
          v-if="book"
          :book="book"
          :can-request="canRequest"
          :busy="busy"
          :submitting="pending === book.workKey"
          media
          @request="handleAction"
          @dismiss="handleDismiss"
        />
        <span v-else aria-hidden="true" class="block h-9 rounded-md bg-cover-chip-foreground/15 min-[700px]:w-56 [@media(pointer:coarse)]:h-11" />
      </div>
    </DiscoverBackdrop>
  </section>
</template>
