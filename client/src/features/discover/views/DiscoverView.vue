<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { Loader2 } from '@lucide/vue'
import { useDocumentVisibility } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { Permission, type DiscoverAwardId, type DiscoverBrowseSettings, type DiscoverBrowseSource, type DiscoverItem } from '@bookorbit/types'
import EmptyState from '@/components/EmptyState.vue'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { formatNumber } from '@/i18n/formatters'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { useDiscoverRatings } from '../composables/useDiscoverRatings'
import { useDiscoverBrowse } from '../composables/useDiscoverBrowse'
import { useDiscoverBrowseSections } from '../composables/useDiscoverBrowseSections'
import { useDiscoverSession } from '../composables/discover-session'
import { useDiscoverHistory, type DiscoverSelection } from '../composables/useDiscoverHistory'
import { dismissBook } from '../composables/useDiscoverDismissals'
import { useDiscoverRequests } from '../composables/useDiscoverRequests'
import { canDismiss, requestableBooks } from '../lib/discover-books'
import DiscoverRateStrip from '../components/DiscoverRateStrip.vue'
import DiscoverBrowseBar from '../components/DiscoverBrowseBar.vue'
import DiscoverHeaderSection from '../components/DiscoverHeaderSection.vue'
import DiscoverPager from '../components/DiscoverPager.vue'
import DiscoverPanel from '../components/DiscoverPanel.vue'
import DiscoverDestinationDialog from '../components/DiscoverDestinationDialog.vue'

const { t } = useI18n()
const { learnedText } = useDiscoverLabels()
const { hasPermission } = usePermissions()
const session = useDiscoverSession()
const browse = useDiscoverBrowse(session)
const { response, settings, loading, error, fetchError, shownQuery, sort, q, refresh, setPage, setSort, setQuery } = browse
const { snapshot, sections, headers, latestBook } = useDiscoverBrowseSections(browse, session)
const { rateBooks, submit } = useDiscoverRatings(session, snapshot, () => t('discover.picks.skipFailed'))
const { enabled, pending, busy, progress, requestBook, requestAll, prompt, saveDestinations, cancelDestinations } = useDiscoverRequests({
  latestBook,
  restricted: () => response.value?.restricted === true,
})

const { viewMode, portraitCoverSize, gridGap, tableDensity } = useDisplaySettings()
const discoverMode = computed({
  get: () => (viewMode.value === 'table' ? 'list' : viewMode.value),
  set: (value) => {
    viewMode.value = value
  },
})
const { libraries, fetchLibraries } = useLibraries()
const libraryId = computed(() => {
  const id = browse.library.value
  return libraries.value.some((library) => library.id === id) ? id : undefined
})
onMounted(fetchLibraries)

watch(
  response,
  (answer) => {
    if (answer && session.value) session.value.restricted.value = answer.restricted
  },
  { immediate: true, flush: 'sync' },
)
watch(fetchError, (failed) => {
  if (failed && response.value) toast.error(t('discover.loadError'))
})
const learned = computed(() => learnedText(response.value?.learned))

const canRequest = computed(() => enabled.value && !response.value?.restricted)
const allSourcesOff = computed(() => {
  if (!response.value) return false
  const { sourcesOff, awardsOff } = response.value.settings
  const { sources, awards } = response.value.offered
  return (
    sources.length > 0 &&
    sources.every((source) => sourcesOff.includes(source) || (source === 'awards' && awards.every((award) => awardsOff.includes(award))))
  )
})

const visibility = useDocumentVisibility()
let polls = 0
watch(
  session,
  () => {
    polls = 0
  },
  { flush: 'sync' },
)
watch([response, loading, visibility], ([answer, active, state], _, onCleanup) => {
  if (answer?.personal !== 'building' || answer.page !== 1 || shownQuery.value || allSourcesOff.value || active || state !== 'visible' || polls >= 12)
    return
  const timer = setTimeout(() => {
    polls += 1
    refresh()
  }, 15_000)
  onCleanup(() => clearTimeout(timer))
})

async function notifySave(save: Promise<boolean>) {
  const current = session.value
  if (!(await save) && current === session.value) toast.error(t('discover.browse.saveError'))
}

function handleSource(source: DiscoverBrowseSource) {
  return notifySave(browse.toggleSource(source))
}

function handleAward(award: DiscoverAwardId) {
  return notifySave(browse.toggleAward(award))
}

function handlePageSize(size: DiscoverBrowseSettings['pageSize']) {
  return notifySave(browse.setPageSize(size))
}

function handleLibrary(id: number | null) {
  return notifySave(browse.setLibrary(id))
}

function handleShowAllSources() {
  return notifySave(browse.showAllSources())
}

function clearSearch() {
  setQuery('')
}

const canManageProviders = computed(() => hasPermission(Permission.ManageMetadataConfig))
const notice = computed(() => {
  if (!snapshot.value) return null
  const { restricted, personal } = snapshot.value
  if (restricted) return 'restricted'
  if (shownQuery.value || response.value?.page !== 1 || response.value?.settings.sourcesOff.includes('for_you')) return null
  return personal === 'ready' ? null : personal
})
const progressLabel = computed(() =>
  progress.value && canRequest.value
    ? t('discover.requestProgress', { index: formatNumber(progress.value.index), total: formatNumber(progress.value.total) })
    : '',
)

const heading = useTemplateRef<HTMLElement>('heading')
const page = useTemplateRef<HTMLElement>('page')
const scroller = useTemplateRef<HTMLElement>('scroller')

function handlePage(value: number) {
  if (value === response.value?.page) return
  void setPage(value)
}

watch(
  browse.shownKey,
  (key, previous) => {
    if (key && previous && scroller.value) scroller.value.scrollTop = 0
  },
  { flush: 'post' },
)
const picked = shallowRef<DiscoverSelection | null>(null)
const selectedSection = computed(() => sections.value.find(({ id }) => id === picked.value?.sectionId) ?? null)
const selectedTotal = computed(() => headers.value.find(({ id }) => id === picked.value?.sectionId)?.total)
const detail = computed(() => selectedSection.value?.items.find(({ workKey }) => workKey === picked.value?.workKey) ?? null)
const confirming = shallowRef(false)
const count = computed(() => (selectedSection.value ? requestableBooks(selectedSection.value).length : 0))

let opener: HTMLElement | null = null
let confirmOpener: HTMLElement | null = null

useDiscoverHistory(
  page,
  picked,
  (trigger) => {
    opener = trigger
  },
  scroller,
)

function closePanel() {
  picked.value = null
  confirming.value = false
}

function restoreFocus() {
  if (picked.value) return
  if (opener?.isConnected) opener.focus()
  else heading.value?.focus()
  opener = null
}

function openRow(id: string, trigger: HTMLElement) {
  opener = trigger
  picked.value = { sectionId: id, fromRow: true }
}

function openBook(id: string, book: DiscoverItem, trigger: HTMLElement) {
  opener = trigger
  picked.value = { sectionId: id, workKey: book.workKey, fromRow: false }
}

function openRowBook(book: DiscoverItem) {
  if (picked.value) picked.value = { ...picked.value, workKey: book.workKey }
}

function backToRow() {
  if (picked.value) picked.value = { sectionId: picked.value.sectionId, fromRow: true }
}

function handleDismiss(book: DiscoverItem) {
  if (!session.value || !snapshot.value || !selectedSection.value || !canDismiss(selectedSection.value, book)) return
  const previous = snapshot.value
  closePanel()
  void dismissBook(session.value, book, previous)
}

function askToRequestAll(trigger: HTMLElement | null) {
  if (!canRequest.value || busy.value || !count.value) return
  confirmOpener = trigger
  confirming.value = true
}

function cancelConfirm() {
  confirming.value = false
}

function confirmRequestAll() {
  cancelConfirm()
  if (selectedSection.value && count.value) void requestAll(selectedSection.value)
}

function restoreConfirmFocus(event: Event) {
  event.preventDefault()
  if (prompt.value) return
  const trigger = confirmOpener
  if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus()
  else document.querySelector<HTMLElement>('[data-slot="sheet-content"] h2')?.focus()
  confirmOpener = null
}

watch(session, closePanel)
watch(canRequest, (allowed) => {
  if (!allowed) cancelConfirm()
})
watch([selectedSection, detail], ([section, book]) => {
  if (!picked.value) return
  if (!section || (!book && !picked.value.fromRow)) closePanel()
  else if (!book && picked.value.workKey) backToRow()
})
</script>

<template>
  <div ref="page" class="flex h-full min-w-0 flex-col">
    <div ref="heading" tabindex="-1" class="shrink-0 outline-none">
      <DiscoverBrowseBar
        v-model:view-mode="discoverMode"
        v-model:cover-size="portraitCoverSize"
        v-model:grid-gap="gridGap"
        v-model:row-density="tableDensity"
        :q="q"
        :sort="sort"
        :offered="response?.offered"
        :settings="settings"
        :libraries="libraries"
        :library-id="libraryId"
        :scroll-container="scroller"
        class="mb-0!"
        @search="setQuery"
        @sort="setSort"
        @toggle-source="handleSource"
        @toggle-award="handleAward"
        @page-size="handlePageSize"
        @library="handleLibrary"
      >
        <template #subtitle>
          <p>{{ t('discover.subtitle') }}</p>
          <p v-if="learned">{{ learned }}</p>
        </template>
      </DiscoverBrowseBar>
    </div>

    <div ref="scroller" data-discover-scroll class="@container/page min-h-0 flex-1 overflow-y-auto pt-3 pe-2 pb-8">
      <p v-if="!picked" role="status" class="mb-3 text-sm text-muted-foreground" :class="{ 'sr-only': !progressLabel }">{{ progressLabel }}</p>
      <LoadErrorPanel
        v-if="error && !response"
        :message="t('discover.loadError')"
        class="[@media(pointer:coarse)]:[&_button]:min-h-11"
        @retry="refresh"
      />
      <div
        v-else-if="!response"
        role="status"
        class="flex items-center gap-2 rounded-md border border-border bg-card/60 p-5 text-sm text-muted-foreground"
      >
        <Loader2 :size="16" class="motion-safe:animate-spin" aria-hidden="true" />{{ t('discover.loading') }}
      </div>
      <div v-else class="space-y-5" :aria-busy="loading">
        <EmptyState v-if="allSourcesOff" icon="compass" :title="t('discover.browse.allSourcesOff')">
          <template #actions>
            <button type="button" class="rounded-md border border-input px-3 py-2 text-sm font-medium hover:bg-muted" @click="handleShowAllSources">
              {{ t('discover.browse.showAllSources') }}
            </button>
          </template>
        </EmptyState>
        <EmptyState v-else-if="shownQuery && !headers.length" icon="compass" :title="t('discover.browse.searchEmpty', { query: shownQuery })">
          <template #actions>
            <button type="button" class="rounded-md border border-input px-3 py-2 text-sm font-medium hover:bg-muted" @click="clearSearch">
              {{ t('discover.browse.clearSearch') }}
            </button>
          </template>
        </EmptyState>
        <template v-else>
          <EmptyState
            v-if="notice"
            icon="compass"
            :title="t(`discover.states.${notice}.title`)"
            :hint="t(`discover.states.${notice}.hint`)"
            :role="notice === 'building' ? 'status' : undefined"
          >
            <template v-if="notice === 'source_off' && canManageProviders" #actions>
              <RouterLink
                :to="{ name: 'settings-metadata-providers' }"
                class="inline-flex min-h-11 items-center rounded-md border border-input px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {{ t('discover.providerSettings') }}
              </RouterLink>
            </template>
          </EmptyState>
          <EmptyState v-else-if="!headers.length && !rateBooks.length" icon="compass" :title="t('discover.empty')" />

          <DiscoverRateStrip v-if="rateBooks.length" :books="rateBooks" @submit="submit" />

          <DiscoverHeaderSection
            v-for="(header, index) in headers"
            :key="header.id"
            :header="header"
            :view-mode="discoverMode"
            :cover-size="portraitCoverSize"
            :grid-gap="gridGap"
            :row-density="tableDensity"
            :eager="index === 0"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            @row="openRow"
            @detail="openBook"
            @request="requestBook"
          />
          <DiscoverPager :page="response.page" :page-count="response.pageCount" @page="handlePage" />
        </template>
      </div>
    </div>

    <DiscoverPanel
      :section="selectedSection"
      :detail="detail"
      :from-row="picked?.fromRow ?? false"
      :can-request="canRequest"
      :busy="busy"
      :pending="pending"
      :progress-label="progressLabel"
      :total="selectedTotal"
      @close="closePanel"
      @restore-focus="restoreFocus"
      @request="requestBook"
      @request-all="askToRequestAll"
      @detail="openRowBook"
      @back="backToRow"
      @dismiss="handleDismiss"
    />

    <ConfirmDialog
      :open="confirming"
      :title="t('discover.confirmTitle', { count })"
      :description="t('discover.confirmDescription')"
      :confirm-label="t('bookRequests.search.request')"
      :confirm-disabled="!count"
      :destructive="false"
      @confirm="confirmRequestAll"
      @cancel="cancelConfirm"
      @close-auto-focus="restoreConfirmFocus"
    />
    <DiscoverDestinationDialog
      v-if="prompt"
      :prompt="prompt"
      @confirm="saveDestinations"
      @cancel="cancelDestinations"
      @close-auto-focus="restoreConfirmFocus"
    />
  </div>
</template>
