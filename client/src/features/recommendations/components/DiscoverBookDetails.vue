<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { ChevronDown } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { SheetTitle } from '@/components/ui/sheet'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { useDiscoverLikes } from '../composables/useDiscoverLikes'
import { awardMentions } from '../lib/discover-awards'
import { usesSquareCover } from '../lib/discover-books'
import { isLongDescription } from '../lib/discover-description'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverActions from './DiscoverActions.vue'
import DiscoverAwardsList from './DiscoverAwardsList.vue'
import DiscoverOpinions from './DiscoverOpinions.vue'
import DiscoverScoreBreakdown from './DiscoverScoreBreakdown.vue'

const AWARD_SOURCE = / (winner|nominee) \d{4}$/

// One panel trail holds several of these.
const descriptionId = useId()
const props = defineProps<{
  book: DiscoverItem
  section: DiscoverSection
  canRequest: boolean
  busy: boolean
  pending: string | null
  /** Another book is open over this one: hidden, with its place and opened cards kept for Back. */
  covered?: boolean
}>()
const emit = defineEmits<{ request: [book: DiscoverItem]; dismiss: [book: DiscoverItem]; awardLink: []; open: [book: DiscoverItem] }>()
const { t } = useI18n()
const { authorsText, reasonText, signalText, releaseText } = useDiscoverLabels()
const { isLiked, toggleLike } = useDiscoverLikes()
const liked = computed(() => isLiked(props.book))
const liking = ref(false)

const authors = computed(() => authorsText(props.book.authors))
// The Audible rating leads the reviews, so Why this pick leaves it out.
const signals = computed(() => {
  const { signals = [], matchSeed } = props.book
  const lines = signals.filter((signal) => signal.kind !== 'rating')
  if (matchSeed && !lines.some((signal) => 'seedTitle' in signal && signal.seedTitle === matchSeed)) {
    lines.push({ kind: 'seeds', seedTitle: matchSeed, otherSeedCount: 0 })
  }
  return lines.slice(0, 3).map(signalText).filter(Boolean)
})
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
const longDescription = computed(() => isLongDescription(props.book.description))
const descriptionOpen = ref(false)
watch(
  () => props.book.workKey,
  () => {
    descriptionOpen.value = false
  },
)
const scroller = useTemplateRef<HTMLElement>('scroller')
let place = 0
watch(
  () => props.covered,
  async (covered) => {
    if (covered) {
      place = scroller.value?.scrollTop ?? 0
      return
    }
    await nextTick()
    if (scroller.value) scroller.value.scrollTop = place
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

function openBook(book: DiscoverItem) {
  emit('open', book)
}

function toggleDescription() {
  descriptionOpen.value = !descriptionOpen.value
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
  <div v-show="!covered" class="flex min-h-0 flex-1 flex-col">
    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div class="flex gap-5">
        <DiscoverCover
          :book="book"
          :shape="usesSquareCover(section.kind) ? 'square' : 'portrait'"
          :winner="book.reason?.kind === 'award' && book.reason.result === 'winner'"
          class="w-24 self-start sm:w-32"
        />
        <div class="min-w-0 flex-1 wrap-anywhere">
          <SheetTitle v-if="!covered" tabindex="-1" class="outline-none text-xl leading-6 font-bold tracking-tight">{{ book.title }}</SheetTitle>
          <p v-if="book.subtitle" class="mt-0.5 text-sm">{{ book.subtitle }}</p>
          <p v-if="authors" class="mt-1 text-sm">{{ authors }}</p>
          <p v-if="series" class="text-[13px] text-muted-foreground">{{ series }}</p>
          <p v-if="book.year !== null" class="text-[13px] text-muted-foreground">{{ book.year }}</p>
          <p v-if="reason" class="mt-2 text-[13px] text-muted-foreground">{{ reason }}</p>
        </div>
      </div>
      <div class="mt-5 *:first:mt-0">
        <div v-if="signals.length">
          <h3 class="text-sm font-semibold">{{ t('recommendations.picks.why') }}</h3>
          <ul class="mt-1 space-y-0.5 text-[13px] text-muted-foreground">
            <li v-for="(signal, index) in signals" :key="index" class="wrap-anywhere">{{ signal }}</li>
          </ul>
        </div>
        <DiscoverScoreBreakdown v-if="book.score" :key="`score:${book.workKey}`" :score="book.score" />
        <DiscoverAwardsList :key="`awards:${book.workKey}`" :awards="awards" @award-link="handleAwardLink" />
        <p v-if="book.releaseDate" class="mt-3 text-sm text-muted-foreground">{{ releaseText(book) }}</p>

        <section v-if="book.description" class="mt-5 rounded-lg border border-border bg-card px-3 py-3" :aria-label="t('recommendations.about')">
          <h3 class="text-sm font-medium">{{ t('recommendations.about') }}</h3>
          <p
            :id="descriptionId"
            class="mt-1.5 text-sm leading-relaxed wrap-anywhere whitespace-pre-line text-muted-foreground"
            :class="{ 'line-clamp-4': longDescription && !descriptionOpen }"
            v-text="book.description"
          />
          <button
            v-if="longDescription"
            type="button"
            class="-mb-2 inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-md text-[13px] font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
            :aria-controls="descriptionId"
            :aria-expanded="descriptionOpen"
            @click="toggleDescription"
          >
            {{ descriptionOpen ? t('recommendations.showLess') : t('recommendations.readMore') }}
            <ChevronDown :size="14" :class="{ 'rotate-180': descriptionOpen }" aria-hidden="true" />
          </button>
        </section>
      </div>
      <!-- Last, so nothing moves when the reviews arrive. -->
      <DiscoverOpinions :key="book.workKey" :book="book" :active="!covered" class="mt-4" @open="openBook" />
    </div>
    <!-- The book's actions stay in reach at the foot of the panel, as in the Requests panel, however long the page above runs. -->
    <footer class="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-background px-5 py-3">
      <DiscoverActions
        :book="book"
        :can-request="canRequest"
        :busy="busy"
        :submitting="pending === book.workKey"
        show-like
        :liked="liked"
        :liking="liking"
        class="w-full"
        @request="handleRequest"
        @dismiss="handleDismiss"
        @like="handleLike"
      />
    </footer>
  </div>
</template>
