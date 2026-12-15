<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, shallowRef } from 'vue'
import { BookOpen, Check, ChevronDown, ChevronRight, Clock, ExternalLink, Library, ListFilter, Trophy, WandSparkles } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatNumber } from '@/i18n/formatters'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { bookState, httpsUrl, isPersonalSection, sectionCounts, usesSquareCover, type DiscoverFilter } from '../lib/discover-books'
import { awardLocation, headerLocation, shelfAwardId } from '../lib/discover-awards'
import DiscoverCover from './DiscoverCover.vue'
import DiscoverBookAction from './DiscoverBookAction.vue'
import DiscoverRequestButton from './DiscoverRequestButton.vue'

// `total` is the whole list's size when the panel holds only the shelf's first books.
const props = defineProps<{ section: DiscoverSection; canRequest: boolean; busy: boolean; pending: string | null; total?: number }>()
const emit = defineEmits<{
  detail: [book: DiscoverItem, trigger: HTMLElement]
  request: [book: DiscoverItem]
  requestAll: []
}>()
const { t } = useI18n()
const { authorsText, reasonText } = useDiscoverLabels()
const options = [
  { id: 'all', icon: BookOpen },
  { id: 'available', icon: WandSparkles },
  { id: 'requested', icon: Clock },
  { id: 'owned', icon: Library },
] as const
const filter = shallowRef<DiscoverFilter>('all')
const selected = shallowRef<Set<string> | null>(null)
const counts = computed(() => sectionCounts(props.section.items))
const batchLabel = computed(() =>
  t(counts.value.available === counts.value.all ? 'discover.requestAll' : 'discover.requestSome', { count: formatNumber(counts.value.available) }),
)
const square = computed(() => usesSquareCover(props.section.kind))
const awardId = computed(() => (props.section.kind === 'award' ? shelfAwardId(props.section.id) : null))
const total = computed(() => Math.max(props.total ?? 0, props.section.items.length))
const partial = computed(() => total.value > props.section.items.length)
const countsText = computed(() => {
  const values = { count: counts.value.all, owned: formatNumber(counts.value.owned), requested: formatNumber(counts.value.requested) }
  return partial.value
    ? t('discover.rowCountsPartial', { ...values, count: formatNumber(counts.value.all), total: formatNumber(total.value) })
    : t('discover.rowCounts', values)
})
const showAll = computed(() => (partial.value && !awardId.value ? headerLocation(props.section) : null))
const sourceUrl = computed(() => (props.section.kind === 'list' ? httpsUrl(props.section.sourceUrl)?.href : undefined))
const books = computed(() =>
  props.section.items
    .filter((book) => !selected.value || selected.value.has(book.workKey))
    .map((book) => ({
      book,
      authors: authorsText(book.authors),
      winner: book.reason?.kind === 'award' && book.reason.result === 'winner',
      like: isPersonalSection(props.section.kind) ? reasonText(book, true) : null,
    })),
)

function pickFilter(value: DiscoverFilter) {
  filter.value = value
  selected.value = new Set(props.section.items.filter((book) => value === 'all' || bookState(book) === value).map((book) => book.workKey))
}

function detailLabel(book: DiscoverItem, winner: boolean) {
  const label = t(winner ? 'discover.winnerDetails' : 'discover.bookDetails', { title: book.title })
  return book.read ? t('discover.picks.withRead', { label }) : label
}

function handleDetail(book: DiscoverItem, event: MouseEvent) {
  emit('detail', book, event.currentTarget as HTMLElement)
}

function handleRequest(book: DiscoverItem) {
  emit('request', book)
}

function handleRequestAll() {
  emit('requestAll')
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="border-b border-border px-5 pb-4">
      <p class="text-[13px] text-muted-foreground tabular-nums">
        {{ countsText }}
      </p>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <RouterLink
          v-if="awardId"
          :to="awardLocation(awardId)"
          class="inline-flex min-h-11 items-center gap-1 rounded-lg border border-input px-3 text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {{ t('discover.awards.allYears') }}
          <ChevronRight :size="14" class="rtl:rotate-180" aria-hidden="true" />
        </RouterLink>
        <RouterLink
          v-if="showAll"
          :to="showAll"
          class="inline-flex min-h-11 items-center gap-1 rounded-lg border border-input px-3 text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {{ t('discover.browse.showAll', { count: formatNumber(total) }) }}
          <ChevronRight :size="14" class="rtl:rotate-180" aria-hidden="true" />
        </RouterLink>
        <a
          v-if="sourceUrl"
          :href="sourceUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {{ t('discover.picks.viewSource') }}
          <ExternalLink :size="13" aria-hidden="true" />
        </a>
        <DiscoverRequestButton
          v-if="canRequest && counts.available > 0"
          class="h-9 px-3 text-[13px]"
          :label="batchLabel"
          :accessible-name="batchLabel"
          :disabled="busy"
          @request="handleRequestAll"
        />
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-input px-3 text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
              :aria-label="t('discover.filterLabel')"
            >
              <ListFilter :size="14" aria-hidden="true" />
              {{ t(filter === 'all' ? 'discover.filter' : `discover.filters.${filter}`) }}
              <ChevronDown :size="13" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="min-w-44">
            <DropdownMenuRadioGroup :model-value="filter">
              <DropdownMenuRadioItem
                v-for="option in options"
                :key="option.id"
                :value="option.id"
                class="gap-2 [@media(pointer:coarse)]:min-h-11"
                @select="pickFilter(option.id)"
              >
                <component :is="option.icon" :size="14" aria-hidden="true" />
                <span class="flex-1">{{ t(`discover.filters.${option.id}`) }}</span>
                <span class="text-xs text-muted-foreground tabular-nums">{{ formatNumber(counts[option.id]) }}</span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-5">
      <p v-if="!books.length" class="py-12 text-center text-sm text-muted-foreground">{{ t('discover.noFilterMatches') }}</p>
      <ul v-else class="divide-y divide-border">
        <li v-for="{ book, authors, winner, like } in books" :key="book.workKey" class="flex items-center gap-3.5 py-3">
          <button
            type="button"
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-md text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :aria-label="detailLabel(book, winner)"
            @click="handleDetail(book, $event)"
          >
            <span class="flex w-16 shrink-0 justify-center">
              <DiscoverCover :book="book" :square="square" class="h-16" />
            </span>
            <span class="min-w-0">
              <span class="block truncate text-sm font-semibold" :title="book.title">{{ book.title }}</span>
              <span class="block truncate text-[13px] text-muted-foreground">
                {{
                  section.kind !== 'list' && book.year !== null
                    ? authors
                      ? t('discover.authorYear', { authors, year: book.year })
                      : book.year
                    : authors
                }}
              </span>
              <span v-if="winner || book.read" class="mt-0.5 flex items-center gap-3 text-xs font-medium">
                <span v-if="winner" class="inline-flex items-center gap-1 text-primary">
                  <Trophy :size="12" aria-hidden="true" />{{ t('discover.winner') }}
                </span>
                <span v-if="book.read" data-discover-read class="inline-flex items-center gap-1 text-muted-foreground">
                  <Check :size="12" aria-hidden="true" />{{ t('discover.picks.read') }}
                </span>
              </span>
              <span v-else-if="like" class="block truncate text-xs text-muted-foreground">{{ like }}</span>
            </span>
          </button>
          <DiscoverBookAction
            :book="book"
            :can-request="canRequest"
            :busy="busy"
            :submitting="pending === book.workKey"
            class="w-24 sm:w-28"
            @request="handleRequest"
          />
        </li>
      </ul>
    </div>
  </div>
</template>
