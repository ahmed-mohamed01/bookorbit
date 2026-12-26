<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, Loader2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import EmptyState from '@/components/EmptyState.vue'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { formatNumber } from '@/i18n/formatters'
import DiscoverBrowseBar from '../components/DiscoverBrowseBar.vue'
import DiscoverCard from '../components/DiscoverCard.vue'
import DiscoverDestinationDialog from '../components/DiscoverDestinationDialog.vue'
import DiscoverIndexRow from '../components/DiscoverIndexRow.vue'
import DiscoverPager from '../components/DiscoverPager.vue'
import DiscoverPanel from '../components/DiscoverPanel.vue'
import { useDiscoverSession } from '../composables/discover-session'
import { dismissBook, isDismissed } from '../composables/useDiscoverDismissals'
import { useDiscoverHeader } from '../composables/useDiscoverHeader'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { useDiscoverRequests } from '../composables/useDiscoverRequests'
import { awardLocation } from '../lib/discover-awards'
import { canDismiss, isPersonalSection, usesSquareCover } from '../lib/discover-books'

const { t } = useI18n()
const { sectionTitle, sourceLabel, headerDescription, awardShortTitle, rowSourceTag, cardReason } = useDiscoverLabels()
const session = useDiscoverSession()
const { response, q, shownQuery, state, setPage, setQuery, refresh, latestBook } = useDiscoverHeader(session)
const { enabled, pending, busy, requestBook, prompt, saveDestinations, cancelDestinations } = useDiscoverRequests({
  latestBook,
  restricted: () => session.value?.restricted.value === true,
})
const canRequest = computed(() => enabled.value && !session.value?.restricted.value)
const { viewMode, portraitCoverSize, gridGap, tableDensity } = useDisplaySettings()
const discoverMode = computed({
  get: () => (viewMode.value === 'table' ? 'list' : viewMode.value),
  set: (value) => {
    viewMode.value = value
  },
})

const section = computed<DiscoverSection | null>(() => {
  const header = response.value?.header
  return header ? { ...header, kind: header.kind === 'highly_recommended' ? 'list' : header.kind } : null
})
const title = computed(() => (section.value ? sectionTitle(section.value) : t('recommendations.browse.listTitle')))
const cardRow = computed(() => (response.value ? { kind: response.value.header.kind, title: response.value.header.title } : undefined))
const about = computed(() => (response.value ? headerDescription(response.value.header) : ''))
const source = computed(() => {
  if (!section.value || !response.value) return ''
  const label = sourceLabel(section.value) || t(`recommendations.browse.sources.${response.value.header.source}`)
  return rowSourceTag(response.value.header, label, title.value, about.value)
})
const awardLink = computed(() => {
  const header = response.value?.header
  return header?.kind === 'award' && header.about && header.awardId ? awardLocation(header.awardId, header.year ?? undefined) : null
})
const books = computed(() => {
  if (!section.value) return []
  const { kind, items } = section.value
  const dismissals = session.value?.dismissals.value
  return items.filter((book) => !isPersonalSection(kind) || !isDismissed(dismissals, book)).map(latestBook)
})
const square = computed(() => !!section.value && usesSquareCover(section.value.kind))
const showSentiment = computed(() => response.value?.header.kind === 'highly_recommended')
// The reason line keeps one height across the page, but only when some card has a reason to show.
const showReason = computed(() => books.value.some((book) => cardReason(book, cardRow.value)))
const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(auto-fill, min(100%, ${portraitCoverSize.value}px))`,
  gap: `${gridGap.value}px`,
}))

const scroller = useTemplateRef<HTMLElement>('scroller')
const heading = useTemplateRef<HTMLElement>('heading')
const selectedKey = shallowRef<string | null>(null)
const detail = computed(() => books.value.find(({ workKey }) => workKey === selectedKey.value) ?? null)
let opener: HTMLElement | null = null

function openBook(book: DiscoverItem, trigger: HTMLElement) {
  selectedKey.value = book.workKey
  opener = trigger
}

function closePanel() {
  selectedKey.value = null
}

function restoreFocus() {
  if (opener?.isConnected) opener.focus({ preventScroll: true })
  else heading.value?.focus({ preventScroll: true })
  opener = null
}

function handleDismiss(book: DiscoverItem) {
  const current = session.value
  if (!current || !section.value || !canDismiss(section.value, book)) return
  closePanel()
  void dismissBook(current, book, {
    generatedAt: null,
    personal: 'ready',
    restricted: current.restricted.value,
    sections: [section.value],
  })
}

function clearSearch() {
  setQuery('')
}

watch(state, (value) => {
  if (value === 'error' && books.value.length) toast.error(t('recommendations.loadError'))
})
watch(
  response,
  () => {
    if (scroller.value) scroller.value.scrollTop = 0
    closePanel()
  },
  { flush: 'post' },
)
watch(detail, (book) => {
  if (!book) closePanel()
})
</script>

<template>
  <div class="flex h-full min-w-0 flex-col">
    <div ref="heading" tabindex="-1" class="shrink-0 outline-none">
      <DiscoverBrowseBar
        v-model:view-mode="discoverMode"
        v-model:cover-size="portraitCoverSize"
        v-model:grid-gap="gridGap"
        v-model:row-density="tableDensity"
        :title="title"
        :q="q"
        :scroll-container="scroller"
        @search="setQuery"
      >
        <template v-if="response" #subtitle>
          <span v-if="source">{{ source }} · </span
          >{{ t('recommendations.browse.bookCount', { count: response.header.total, shown: formatNumber(response.header.total) }) }}
          <p v-if="about" data-discover-about class="max-w-prose wrap-anywhere">
            {{ about }}
            <RouterLink
              v-if="awardLink"
              :to="awardLink"
              class="rounded-sm font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              :aria-label="t('recommendations.picks.header.moreAbout', { award: awardShortTitle(response.header.awardId!, title) })"
            >
              {{ t('recommendations.awards.more') }}
            </RouterLink>
          </p>
        </template>
      </DiscoverBrowseBar>
      <RouterLink
        v-if="state !== 'not-found'"
        :to="{ name: 'recommendations' }"
        class="mb-2 inline-flex min-h-11 items-center gap-1 rounded-md pe-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <ChevronLeft :size="16" class="rtl:rotate-180" aria-hidden="true" />
        {{ t('recommendations.browse.listBack') }}
      </RouterLink>
    </div>

    <div ref="scroller" class="@container/page min-h-0 flex-1 space-y-5 overflow-y-auto pe-2 pb-8">
      <EmptyState v-if="state === 'not-found'" icon="compass" :title="t('recommendations.browse.listNotFound')" role="alert" class="rounded-md">
        <template #actions>
          <RouterLink
            :to="{ name: 'recommendations' }"
            class="inline-flex min-h-11 items-center gap-1 rounded-md border border-input px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ChevronLeft :size="16" class="rtl:rotate-180" aria-hidden="true" />
            {{ t('recommendations.browse.listBack') }}
          </RouterLink>
        </template>
      </EmptyState>
      <LoadErrorPanel v-else-if="state === 'error' && !books.length" :message="t('recommendations.loadError')" @retry="refresh" />
      <div
        v-else-if="state === 'loading' && !response"
        role="status"
        class="flex items-center gap-2 rounded-md border border-border bg-card/60 p-5 text-sm text-muted-foreground"
      >
        <Loader2 :size="16" class="motion-safe:animate-spin" aria-hidden="true" />{{ t('recommendations.loading') }}
      </div>
      <div v-else-if="response" class="space-y-5" :aria-busy="state === 'loading'">
        <EmptyState
          v-if="!books.length"
          icon="compass"
          :title="shownQuery ? t('recommendations.browse.searchEmpty', { query: shownQuery }) : t('recommendations.empty')"
          class="rounded-md"
        >
          <template v-if="shownQuery" #actions>
            <button
              type="button"
              class="min-h-11 rounded-md border border-input px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              @click="clearSearch"
            >
              {{ t('recommendations.browse.clearSearch') }}
            </button>
          </template>
        </EmptyState>
        <div v-else-if="discoverMode === 'grid'" class="grid" :style="gridStyle">
          <DiscoverCard
            v-for="book in books"
            :key="book.workKey"
            class="w-full!"
            :book="book"
            :square="square"
            :show-reason="showReason"
            :row="cardRow"
            :show-sentiment="showSentiment"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            @detail="openBook"
            @request="requestBook"
          />
        </div>
        <div v-else class="grid gap-x-3.5 @[40rem]/page:grid-cols-2">
          <DiscoverIndexRow
            v-for="book in books"
            :key="book.workKey"
            :book="book"
            :square="square"
            :density="tableDensity"
            :row="cardRow"
            :show-sentiment="showSentiment"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            @detail="openBook"
            @request="requestBook"
          />
        </div>
        <DiscoverPager :page="response.page" :page-count="response.pageCount" @page="setPage" />
      </div>
    </div>

    <DiscoverPanel
      :section="section"
      :detail="detail"
      :from-row="false"
      :can-request="canRequest"
      :busy="busy"
      :pending="pending"
      progress-label=""
      @close="closePanel"
      @restore-focus="restoreFocus"
      @request="requestBook"
      @dismiss="handleDismiss"
      @award-link="closePanel"
    />
    <DiscoverDestinationDialog v-if="prompt" :prompt="prompt" @confirm="saveDestinations" @cancel="cancelDestinations" />
  </div>
</template>
