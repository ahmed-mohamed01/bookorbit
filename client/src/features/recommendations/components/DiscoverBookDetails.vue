<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, ref, watch } from 'vue'
import { ChevronDown, ThumbsDown, ThumbsUp } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { SheetTitle } from '@/components/ui/sheet'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { useDiscoverLikes } from '../composables/useDiscoverLikes'
import { awardMentions } from '../lib/discover-awards'
import { canDismiss, usesSquareCover } from '../lib/discover-books'
import { isLongDescription } from '../lib/discover-description'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverAwardsList from './DiscoverAwardsList.vue'
import DiscoverOpinions from './DiscoverOpinions.vue'

const AWARD_SOURCE = / (winner|nominee) \d{4}$/

const props = defineProps<{ book: DiscoverItem; section: DiscoverSection; canRequest: boolean; busy: boolean; pending: string | null }>()
const emit = defineEmits<{ request: [book: DiscoverItem]; dismiss: [book: DiscoverItem]; awardLink: [] }>()
const { t } = useI18n()
const { authorsText, reasonText, signalText } = useDiscoverLabels()
const { isLiked, toggleLike } = useDiscoverLikes()
const liked = computed(() => isLiked(props.book))
const liking = ref(false)

const authors = computed(() => authorsText(props.book.authors))
// The Audible rating leads What readers say below, so Why this pick leaves it out.
const signals = computed(
  () =>
    props.book.signals
      ?.filter((signal) => signal.kind !== 'rating')
      .slice(0, 3)
      .map(signalText)
      .filter(Boolean) ?? [],
)
const awards = computed(() => awardMentions(props.book))
// Left out when Why this pick already names the same book or list; the medals below name every award, so it keeps only the lists.
const reason = computed(() => {
  const { reason: why, signals: lines } = props.book
  const told = lines?.some(
    (signal) =>
      (why?.kind === 'seeds' && signal.kind === 'seeds' && signal.seedTitle === why.seedTitle) ||
      (why?.kind === 'list' && !why.otherListCount && signal.kind === 'list' && signal.listTitle === why.listTitle),
  )
  if (told && !props.book.sources?.some((source) => source.trim())) return null
  return reasonText(awards.value.length ? { ...props.book, sources: props.book.sources?.filter((source) => !AWARD_SOURCE.test(source)) } : props.book)
})
const dismissible = computed(() => canDismiss(props.section, props.book))
const longDescription = computed(() => isLongDescription(props.book.description))
const descriptionOpen = ref(false)
watch(
  () => props.book.workKey,
  () => {
    descriptionOpen.value = false
  },
)
const series = computed(() => {
  if (!props.book.seriesName) return null
  if (!props.book.seriesIndex) return props.book.seriesName
  return t('recommendations.seriesNumber', { series: props.book.seriesName, number: props.book.seriesIndex })
})

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleDismiss() {
  emit('dismiss', props.book)
}

async function handleLike() {
  if (liking.value) return
  liking.value = true
  try {
    await toggleLike(props.book)
  } finally {
    liking.value = false
  }
}

function handleAwardLink() {
  emit('awardLink')
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div class="flex gap-5">
        <DiscoverCover
          :book="book"
          :square="usesSquareCover(section.kind)"
          :winner="book.reason?.kind === 'award' && book.reason.result === 'winner'"
          class="w-24 self-start sm:w-32"
        />
        <div class="min-w-0 flex-1 wrap-anywhere">
          <SheetTitle tabindex="-1" class="outline-none text-xl leading-6 font-bold tracking-tight">{{ book.title }}</SheetTitle>
          <p v-if="book.subtitle" class="mt-0.5 text-sm">{{ book.subtitle }}</p>
          <p v-if="authors" class="mt-1 text-sm">{{ authors }}</p>
          <p v-if="series" class="text-[13px] text-muted-foreground">{{ series }}</p>
          <p v-if="book.year !== null" class="text-[13px] text-muted-foreground">{{ book.year }}</p>
          <p v-if="reason" class="mt-2 text-[13px] text-muted-foreground">{{ reason }}</p>
        </div>
      </div>
      <div v-if="signals.length" class="mt-5">
        <h3 class="text-sm font-semibold">{{ t('recommendations.picks.why') }}</h3>
        <ul class="mt-1 space-y-0.5 text-[13px] text-muted-foreground">
          <li v-for="(signal, index) in signals" :key="index" class="wrap-anywhere">{{ signal }}</li>
        </ul>
      </div>
      <DiscoverAwardsList :key="`awards:${book.workKey}`" :awards="awards" @award-link="handleAwardLink" />
      <section v-if="book.description" class="mt-5 rounded-lg border border-border bg-card px-3 py-3" :aria-label="t('recommendations.about')">
        <h3 class="text-sm font-medium">{{ t('recommendations.about') }}</h3>
        <p
          id="discover-book-description"
          class="mt-1.5 text-sm leading-relaxed wrap-anywhere whitespace-pre-line text-muted-foreground"
          :class="{ 'line-clamp-4': longDescription && !descriptionOpen }"
          v-text="book.description"
        />
        <button
          v-if="longDescription"
          type="button"
          class="mt-1 inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-md text-[13px] font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
          aria-controls="discover-book-description"
          :aria-expanded="descriptionOpen"
          @click="descriptionOpen = !descriptionOpen"
        >
          {{ descriptionOpen ? t('recommendations.showLess') : t('recommendations.readMore') }}
          <ChevronDown :size="14" :class="{ 'rotate-180': descriptionOpen }" aria-hidden="true" />
        </button>
      </section>
      <DiscoverOpinions :key="book.workKey" :book="book" />
    </div>
    <!-- The book's actions stay in reach at the foot of the panel, as in the Requests panel, however long the page above runs. -->
    <footer class="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-background px-5 py-3">
      <DiscoverBookAction
        :book="book"
        :can-request="canRequest"
        :busy="busy"
        :submitting="pending === book.workKey"
        class="h-9 px-4 text-[13px]"
        @request="handleRequest"
      />
      <button
        v-if="dismissible"
        type="button"
        class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
        :aria-label="t('recommendations.dismissBook', { title: book.title })"
        :disabled="pending === book.workKey"
        @click="handleDismiss"
      >
        <ThumbsDown :size="14" aria-hidden="true" />{{ t('recommendations.notInterested') }}
      </button>
      <button
        type="button"
        class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[13px] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
        :class="liked ? 'text-primary' : 'text-muted-foreground'"
        :aria-label="t('recommendations.likeBook', { title: book.title })"
        :aria-pressed="liked"
        :disabled="liking"
        @click="handleLike"
      >
        <ThumbsUp :size="14" aria-hidden="true" :fill="liked ? 'currentColor' : 'none'" />{{ t('recommendations.moreLikeThis') }}
      </button>
    </footer>
  </div>
</template>
