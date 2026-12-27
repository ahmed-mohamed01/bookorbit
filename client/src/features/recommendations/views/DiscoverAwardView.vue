<script setup lang="ts">
import { useDiscoverSaved } from '../composables/useDiscoverSaved'
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronLeft, Loader2 } from '@lucide/vue'
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types'
import EmptyState from '@/components/EmptyState.vue'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAwardYearNavigation } from '../composables/useAwardYearNavigation'
import { useDiscoverAward } from '../composables/useDiscoverAward'
import { dismissBook } from '../composables/useDiscoverDismissals'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { useDiscoverRequests } from '../composables/useDiscoverRequests'
import { awardHeadingYear, awardIdFromParam, awardLocation, displayAwardYears, isDiscoverAwardId } from '../lib/discover-awards'
import { awardIcon } from '../lib/discover-award-icons'
import DiscoverAwardYear from '../components/DiscoverAwardYear.vue'
import DiscoverPanel from '../components/DiscoverPanel.vue'
import DiscoverDestinationDialog from '../components/DiscoverDestinationDialog.vue'

const route = useRoute()
const router = useRouter()
const saved = useDiscoverSaved(
  () => true,
  () => 1,
  false,
)
const savedIds = computed(() => new Set(saved.answer.value?.lists?.map(({ id }) => id)))
const { t } = useI18n()
const { awardShortTitle } = useDiscoverLabels()
const id = computed(() => awardIdFromParam(route.params.awardId))
// An old link by id moves to the readable address without a new history entry.
watch(
  () => route.params.awardId,
  (param) => {
    if (isDiscoverAwardId(param) && route.name === 'recommendations-award') void router.replace({ ...awardLocation(param), query: route.query })
  },
  { immediate: true },
)
const query = computed(() => route.query.year)
const { session, catalog, award, error, activeWindows, retryBusy, refreshCatalog, loadNearby, booksFor, failed, loading, retryYear, displayedBook } =
  useDiscoverAward(id)
const { enabled, pending, busy, requestBook, prompt, saveDestinations, cancelDestinations } = useDiscoverRequests()
const icon = computed(() => awardIcon(id.value))
const pageTitle = computed(() => award.value?.title ?? t('recommendations.awards.title'))
// The menu chevron wraps with the title's last word, never onto a line of its own.
const titleHead = computed(() => pageTitle.value.slice(0, pageTitle.value.lastIndexOf(' ') + 1))
const titleTail = computed(() => pageTitle.value.slice(pageTitle.value.lastIndexOf(' ') + 1))

const canRequest = computed(() => enabled.value && !session.value?.restricted.value)
const winnersOnly = shallowRef(false)
const aboutExpanded = shallowRef(false)
const aboutId = useId()
const years = computed(() => displayAwardYears(award.value, winnersOnly.value))
const page = useTemplateRef<HTMLElement>('page')
const heading = useTemplateRef<HTMLElement>('heading')
const strip = useTemplateRef<HTMLElement>('strip')
const list = useTemplateRef<HTMLElement>('list')
const scroller = computed(() => page.value?.closest<HTMLElement>('.app-shell-scroll') ?? undefined)
const { active, jump, loadVisible } = useAwardYearNavigation(scroller, list, strip, id, years, query, winnersOnly, loadNearby)

const picked = shallowRef<{ year: number; workKey: string } | null>(null)
const detail = computed(() => {
  const selection = picked.value
  if (!selection || !years.value.some(({ year }) => year === selection.year)) return null
  const book = booksFor(selection.year).find(({ workKey }) => workKey === selection.workKey)
  return book ? displayedBook(book) : null
})
const detailSection = computed<DiscoverSection | null>(() =>
  award.value ? { id: `award:${award.value.id}`, title: award.value.title, kind: 'award', items: [] } : null,
)
let opener: HTMLElement | null = null

function closePanel() {
  picked.value = null
}

function hideBook(book: DiscoverItem) {
  closePanel()
  if (session.value) void dismissBook(session.value, book)
}

function restoreFocus() {
  if (opener?.isConnected) opener.focus({ preventScroll: true })
  else heading.value?.focus({ preventScroll: true })
  opener = null
}

function openBook(year: number, book: DiscoverItem, trigger: HTMLElement) {
  picked.value = { year, workKey: book.workKey }
  opener = trigger
}

function chooseAward(value: unknown) {
  if (isDiscoverAwardId(value) && value !== id.value) void router.replace(awardLocation(value))
}

function toggleWinners() {
  winnersOnly.value = !winnersOnly.value
}

function toggleAbout() {
  aboutExpanded.value = !aboutExpanded.value
}

function chooseYear(year: number) {
  const awardId = id.value
  if (!awardId) return
  void router.replace(awardLocation(awardId, year)).then(() => {
    if (route.name === 'recommendations-award' && id.value === awardId && awardHeadingYear(years.value, query.value) === year) jump(year, true)
  })
}

watch([id, query, session], closePanel, { flush: 'sync' })
watch([id, session], () => {
  aboutExpanded.value = false
})
watch(detail, (book) => {
  if (!book) closePanel()
})
watch(
  [session, id, activeWindows],
  ([currentSession, awardId, count], [previousSession, previousAwardId, previous]) => {
    if (currentSession === previousSession && awardId === previousAwardId && count < previous) loadVisible()
  },
  { flush: 'post' },
)
</script>

<template>
  <div ref="page" class="min-w-0 pt-2 pb-8 sm:pe-2">
    <div ref="heading" tabindex="-1" class="outline-none">
      <PageTitleRow :title="award?.title ?? t('recommendations.awards.title')" :icon="icon">
        <template #title>
          <DropdownMenu v-if="catalog?.length">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                :aria-label="t('recommendations.awards.chooseAward')"
                class="-ms-1 flex min-h-11 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-md ps-1 pe-1.5 text-start text-[19px] leading-tight font-bold tracking-tight hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:text-[22px]"
              >
                <component :is="icon" :size="18" class="shrink-0 text-warning md:hidden" aria-hidden="true" />
                <span class="min-w-0 break-words sm:whitespace-nowrap"
                  >{{ titleHead
                  }}<span class="whitespace-nowrap"
                    >{{ titleTail
                    }}<ChevronDown :size="18" class="ms-1.5 inline-block align-[-0.15em] text-muted-foreground" aria-hidden="true" /></span
                ></span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" class="min-w-56">
              <DropdownMenuRadioGroup :model-value="id ?? undefined" @update:model-value="chooseAward">
                <DropdownMenuRadioItem v-for="option in catalog" :key="option.id" :value="option.id" class="min-h-11">
                  {{ awardShortTitle(option.id, option.title) }}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <span v-else class="flex min-w-0 items-center gap-2 text-[19px] leading-tight font-bold tracking-tight sm:text-[22px]">
            <component :is="icon" :size="18" class="shrink-0 text-warning md:hidden" aria-hidden="true" />
            <span class="break-words">{{ award?.title ?? t('recommendations.awards.title') }}</span>
          </span>
        </template>
        <!-- The year strip below shows the years, so the subtitle gives only the category. -->
        <template v-if="award?.category" #subtitle>
          <span class="block truncate">{{ award.category }}</span>
        </template>
      </PageTitleRow>
      <div class="mt-2 flex items-center justify-between gap-3">
        <RouterLink
          :to="{ name: 'recommendations' }"
          class="inline-flex min-h-11 items-center gap-1 rounded-md pe-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ChevronLeft :size="16" class="rtl:rotate-180" aria-hidden="true" />
          {{ t('recommendations.awards.back') }}
        </RouterLink>
        <button
          v-if="award"
          type="button"
          :aria-pressed="winnersOnly"
          class="inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :class="winnersOnly ? 'border-warning/50 bg-warning/10 text-warning' : 'border-input bg-card hover:bg-muted'"
          @click="toggleWinners"
        >
          {{ t('recommendations.awards.winnersOnly') }}
        </button>
      </div>
      <div v-if="award?.about" class="mt-1 max-w-[65ch] text-sm leading-relaxed text-muted-foreground">
        <p>
          {{ award.about.summary }}
          <button
            type="button"
            class="ms-1 cursor-pointer rounded-sm font-medium whitespace-nowrap text-foreground underline decoration-muted-foreground/60 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :aria-expanded="aboutExpanded"
            :aria-controls="aboutId"
            @click="toggleAbout"
          >
            {{ t(aboutExpanded ? 'recommendations.awards.less' : 'recommendations.awards.more') }}
          </button>
        </p>
        <p v-show="aboutExpanded" :id="aboutId" class="mt-2 whitespace-pre-line">{{ award.about.details }}</p>
      </div>
    </div>

    <EmptyState v-if="!id || (catalog && !award)" icon="compass" :title="t('recommendations.awards.unavailable')" class="mt-4" />
    <LoadErrorPanel
      v-else-if="error"
      :message="t('recommendations.awards.loadError')"
      class="mt-4 [@media(pointer:coarse)]:[&_button]:min-h-11"
      @retry="refreshCatalog"
    />
    <p
      v-else-if="!catalog"
      role="status"
      class="mt-4 flex items-center gap-2 rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground"
    >
      <Loader2 :size="16" class="motion-safe:animate-spin" aria-hidden="true" />{{ t('recommendations.awards.loading') }}
    </p>
    <EmptyState v-else-if="!years.length" icon="compass" :title="t('recommendations.awards.noWinners')" class="mt-4" />
    <template v-else>
      <p role="status" class="sr-only">
        {{ active !== undefined && loading(active) ? t('recommendations.awards.loadingYear', { year: active }) : '' }}
      </p>
      <nav
        ref="strip"
        :aria-label="t('recommendations.awards.jumpToYear')"
        class="sticky top-0 z-10 -mx-1 mt-2 flex gap-2 overflow-x-auto border-y border-border bg-background p-1.5"
      >
        <button
          v-for="{ year } in years"
          :key="year"
          type="button"
          :data-jump-year="year"
          :aria-current="active === year ? 'true' : undefined"
          class="inline-flex min-h-11 min-w-14 shrink-0 cursor-pointer items-center justify-center rounded-md border px-2 text-sm font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :class="active === year ? 'border-warning/50 bg-warning/10 text-warning' : 'border-border bg-card hover:bg-muted'"
          @click="chooseYear(year)"
        >
          {{ year }}
        </button>
      </nav>
      <div ref="list" :key="id ?? undefined" class="[&>section:last-child]:min-h-[calc(100dvh-5rem)]">
        <DiscoverAwardYear
          v-for="summary in years"
          :key="summary.year"
          :award-id="id"
          :award-title="award?.title"
          :saved="savedIds.has(`award:${id}:${summary.year}`) ? true : undefined"
          :summary="summary"
          :books="booksFor(summary.year)"
          :winners-only="winnersOnly"
          :can-request="canRequest"
          :busy="busy"
          :pending="pending"
          :failed="failed(summary.year)"
          :retry-busy="retryBusy"
          :displayed-book="displayedBook"
          @detail="openBook"
          @request="requestBook"
          @retry="retryYear"
        />
      </div>
    </template>

    <DiscoverPanel
      :section="detailSection"
      :detail="detail"
      :can-request="canRequest"
      :busy="busy"
      :pending="pending"
      @close="closePanel"
      @restore-focus="restoreFocus"
      @request="requestBook"
      @dismiss="hideBook"
      @award-link="closePanel"
    />
    <DiscoverDestinationDialog v-if="prompt" :prompt="prompt" @confirm="saveDestinations" @cancel="cancelDestinations" />
  </div>
</template>
