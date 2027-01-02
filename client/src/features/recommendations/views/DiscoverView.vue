<script setup lang="ts">
import { computed, nextTick, onDeactivated, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronLeft } from '@lucide/vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { useRouter, type LocationQueryRaw, type RouteLocationRaw } from 'vue-router'
import { toast } from 'vue-sonner'
import {
  Permission,
  type DiscoverAwardId,
  type DiscoverBrowseSource,
  type DiscoverItem,
  type DiscoverLatestCard,
  type DiscoverSection,
} from '@bookorbit/types'
import EmptyState from '@/components/EmptyState.vue'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import DiscoverBrowseBar from '../components/DiscoverBrowseBar.vue'
import DiscoverCard from '../components/DiscoverCard.vue'
import DiscoverDestinationDialog from '../components/DiscoverDestinationDialog.vue'
import DiscoverHeaderSection from '../components/DiscoverHeaderSection.vue'
import DiscoverPager from '../components/DiscoverPager.vue'
import DiscoverPanel from '../components/DiscoverPanel.vue'
import DiscoverRateStrip from '../components/DiscoverRateStrip.vue'
import DiscoverReviewsNotice from '../components/DiscoverReviewsNotice.vue'
import DiscoverTodayCard from '../components/DiscoverTodayCard.vue'
import DiscoverViewSwitch from '../components/DiscoverViewSwitch.vue'
import { useDiscoverSession } from '../composables/discover-session'
import { loadAwardCatalog } from '../composables/useDiscoverAward'
import { normalizeQuery, positiveInteger, useDiscoverBrowse } from '../composables/useDiscoverBrowse'
import { useDiscoverBrowseSections } from '../composables/useDiscoverBrowseSections'
import { dismissBook, isDismissed } from '../composables/useDiscoverDismissals'
import { useDiscoverHeader } from '../composables/useDiscoverHeader'
import { useDiscoverHistory, type DiscoverSelection } from '../composables/useDiscoverHistory'
import { useDiscoverListSearch } from '../composables/useDiscoverListSearch'
import { useDiscoverLatest } from '../composables/useDiscoverLatest'
import { useDiscoverRatings } from '../composables/useDiscoverRatings'
import { useDiscoverRequests } from '../composables/useDiscoverRequests'
import { useDiscoverSaved, useDiscoverSaveToggle } from '../composables/useDiscoverSaved'
import { fetchDiscoverHeader, fetchDiscoverLatestCard } from '../api/discover'
import { tasteIdForRow, useDiscoverTastes } from '../composables/useDiscoverTastes'
import { useDiscoverRoute } from '../composables/useDiscoverRoute'
import { requestableBooks } from '../lib/discover-books'
import { feedView, TODAY_SECTION_ID, type DiscoverFeedView } from '../lib/discover-feed'
import {
  cardRow,
  GROUPS,
  hasYear,
  headerRow,
  listFilter,
  listSections,
  matchesBook,
  mixedRows,
  searchRows,
  type DiscoverFeedRow,
} from '../lib/discover-rows'
import { expectsToday, rememberToday } from '../lib/discover-today-hint'

const { t } = useI18n()
const route = useDiscoverRoute()
const router = useRouter()
const { hasPermission } = usePermissions()
const { user } = useAuth()
const session = useDiscoverSession()
const browse = useDiscoverBrowse(session, true)
const { response, settings } = browse
const allSourcesOff = computed(() => {
  const answer = response.value
  if (!answer?.offered.sources.length) return false
  return answer.offered.sources.every(
    (source) =>
      answer.settings.sourcesOff.includes(source) ||
      (source === 'awards' && answer.offered.awards.every((award) => answer.settings.awardsOff.includes(award))),
  )
})
const { snapshot, headers, latestBook } = useDiscoverBrowseSections(browse, session)
const latest = useDiscoverLatest()
const { feed: latestFeed } = latest
const header = useDiscoverHeader(session)
const { rateBooks, submit } = useDiscoverRatings(session, snapshot, () => t('recommendations.picks.skipFailed'))
const {
  enabled,
  pending,
  busy,
  requestBook,
  requestArticleBook,
  articleBookRequested,
  requestAll,
  progress,
  prompt,
  saveDestinations,
  cancelDestinations,
} = useDiscoverRequests({
  latestBook,
  restricted: () => session.value?.restricted.value === true,
})
const canManageSettings = computed(() => hasPermission(Permission.ManageMetadataConfig))
const canOpenDiscoverySettings = computed(() => canManageSettings.value || hasPermission(Permission.ManageAppSettings))
const canRequest = computed(() => enabled.value && !session.value?.restricted.value)
const { libraries, fetchLibraries } = useLibraries()
onMounted(fetchLibraries)

const fullHeader = computed(() => route.name === 'recommendations-header' && route.params.id !== 'saved' && !latestId.value)
const fullSaved = computed(() => route.name === 'recommendations-header' && route.params.id === 'saved')
const latestId = computed(() => {
  const id =
    route.name === 'recommendations-header' && typeof route.params.id === 'string' && route.params.id.startsWith('latest:')
      ? route.params.id.slice(7)
      : route.query.card
  return typeof id === 'string' ? id : null
})
const full = computed(() => fullHeader.value || fullSaved.value || !!latestId.value)
const view = computed<DiscoverFeedView>(() => {
  if (full.value && route.query.view === undefined) return fullSaved.value ? 'saved' : 'lists'
  return feedView(route.query)
})
const {
  available: picksAvailable,
  reserved: picksReserved,
  tastes,
  reviews,
  reviewsBusy,
  pending: pendingTastes,
  rowHidden: tasteRowHidden,
  rowSavedHidden: tasteRowSavedHidden,
  toggleReviews,
  toggleTaste,
  hideRow: hideTasteRow,
  reviewsNotice,
  markReviewsNoticeShown,
  acceptReviewsNotice,
  declineReviewsNotice,
  leaveReviewsNotice,
} = useDiscoverTastes(
  session,
  () => route.active && (view.value === 'for_you' || (fullHeader.value && !!tasteIdForRow(String(route.params.id)))),
  () => hasPermission(Permission.ManageAppSettings),
)
const picksPlace = computed(() => route.active && view.value === 'for_you' && !full.value)
const picksControls = computed(() =>
  picksPlace.value && picksAvailable.value
    ? { tastes: tastes.value, reviews: reviews.value, reviewsBusy: reviewsBusy.value, pending: pendingTastes.value }
    : undefined,
)
function handleReviewsNoticeAccept() {
  acceptReviewsNotice()
  heading.value?.focus({ preventScroll: true })
}
async function handleReviewsNoticeDecline() {
  await declineReviewsNotice()
  if (!reviewsNotice.value) heading.value?.focus({ preventScroll: true })
}
async function handleHideTaste(rowId: string) {
  void hideTasteRow(rowId)
  await nextTick()
  if (tasteRowHidden(rowId)) heading.value?.focus({ preventScroll: true })
}
const onSaved = computed(() => view.value === 'saved' && !full.value)
const savedPage = computed(() => positiveInteger(route.query.savedPage) ?? 1)
const saved = useDiscoverSaved(() => onSaved.value || fullSaved.value, savedPage)
const catalogueSaved = useDiscoverSaved(
  () => view.value === 'lists',
  () => 1,
  false,
)
const savedFirstPage = useDiscoverSaved(
  () => onSaved.value && savedPage.value > 1,
  () => 1,
)
const { isSaved } = useDiscoverSaveToggle()
const { viewMode, tableDensity, portraitCoverSize, gridGap } = useDisplaySettings()
const mode = computed({
  get: () => (viewMode.value === 'table' ? 'list' : viewMode.value),
  set: (value) => {
    viewMode.value = value
  },
})

const shell = useTemplateRef<HTMLElement>('shell')
const scroller = useTemplateRef<HTMLElement>('scroller')
const heading = useTemplateRef<HTMLElement>('heading')
const picked = shallowRef<DiscoverSelection | null>(null)
const feedName = computed(() => t(`recommendations.feed.view.${view.value}`))
const group = computed(() => listFilter(route.query).group)
const award = computed(() => listFilter(route.query).award)
const savedFilter = computed(() => (route.query.filter === 'books' || route.query.filter === 'lists' ? route.query.filter : 'all'))
const filterValues = computed(() =>
  full.value || view.value === 'for_you' ? [] : view.value === 'lists' ? ['all', ...GROUPS] : ['all', 'books', 'lists'],
)
const filter = computed(() => (view.value === 'lists' ? group.value : savedFilter.value))
const localQuery = shallowRef(typeof route.query.q === 'string' ? route.query.q : '')
const query = computed(() => (fullHeader.value ? header.q.value : localQuery.value))
const listSearch = useDiscoverListSearch(
  latestId,
  query,
  computed(() => latest.card.value?.pageCount ?? 0),
)
const placeholder = computed(() => t(`recommendations.v14.search.${full.value ? 'list' : view.value}`))
const expectToday = computed(() => expectsToday(user.value?.id))

function tabLocation(next: DiscoverFeedView): RouteLocationRaw {
  return { name: 'recommendations', query: { library: route.query.library, ...(next !== 'for_you' ? { view: next } : {}) } }
}
function showView(next: DiscoverFeedView) {
  if (next !== view.value || full.value) void router.push(tabLocation(next))
}
// A hidden taste has no page. Replaced, so Back does not return to a blank one.
watch(
  () => route.active && fullHeader.value && tasteRowSavedHidden(String(route.params.id)),
  (hidden) => {
    if (!hidden) return
    if (session.value) session.value.focusFeed.value = true
    void router.replace(tabLocation('for_you'))
  },
  { immediate: true },
)
watch(
  [() => session.value?.focusFeed.value, () => route.active && route.name === 'recommendations', heading],
  ([wanted, shown, target]) => {
    if (!wanted || !shown || !target || !session.value) return
    session.value.focusFeed.value = false
    target.focus({ preventScroll: true })
  },
  { flush: 'post' },
)
// The server leaves out hidden tastes, so one shown again needs a fresh answer.
let tastesShown = 0
watch(
  [() => session.value?.tasteShown.value ?? 0, browse.canBrowse],
  ([shown, browsing]) => {
    if (!browsing || shown === tastesShown) return
    tastesShown = shown
    browse.reloadAfterUnhide()
  },
  { immediate: true },
)
function changeFilter(value: string) {
  const query: LocationQueryRaw = { ...route.query }
  if (view.value === 'lists') {
    query.group = value === 'all' ? undefined : value
    delete query.award
    delete query.pick
  } else query.filter = value === 'all' ? undefined : value
  delete query.page
  void router.replace({ query })
  if (scroller.value) scroller.value.scrollTop = 0
}
function changeAward(value: DiscoverAwardId | null) {
  void router.replace({ query: { ...route.query, award: value ?? undefined, pick: undefined, page: undefined } })
  if (scroller.value) scroller.value.scrollTop = 0
}
function clearAward() {
  changeAward(null)
}
function setSearch(value: string) {
  if (fullHeader.value) header.setQuery(value)
  else if (!full.value && view.value === 'lists') {
    localQuery.value = value
    browse.setQuery(value)
  } else {
    localQuery.value = value
    void router.replace({ query: { ...route.query, q: value || undefined } })
  }
  if (scroller.value) scroller.value.scrollTop = 0
}
function back(event: MouseEvent) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const previous = router.options.history.state.back
  if (route.query.from === 'feed' && typeof previous === 'string' && router.resolve(previous).name === 'recommendations') router.back()
  else void router.replace(returnLocation.value)
}
const returnLocation = computed(() => {
  const previous = typeof route.query.returnTo === 'string' ? router.resolve(route.query.returnTo) : null
  return previous?.name === 'recommendations' ? previous.fullPath : tabLocation(view.value)
})
function showAll(row: DiscoverFeedRow): RouteLocationRaw {
  const query = { view: view.value, from: 'feed', returnTo: route.fullPath, library: route.query.library }
  return row.card && !row.header
    ? { name: 'recommendations-header', params: { id: `latest:${row.card.id}` }, query }
    : { name: 'recommendations-header', params: { id: row.id }, query }
}
function handleCataloguePage(value: number) {
  void browse.setPage(value)
  if (scroller.value) scroller.value.scrollTop = 0
}
function handleHeaderPage(value: number) {
  header.setPage(value)
  if (scroller.value) scroller.value.scrollTop = 0
}
function handleLatestPage(value: number) {
  void router.replace({ query: { ...route.query, cardPage: value > 1 ? String(value) : undefined } })
  if (scroller.value) scroller.value.scrollTop = 0
}
function handleSavedPage(value: number) {
  void router.replace({ query: { ...route.query, savedPage: value > 1 ? String(value) : undefined } })
  if (scroller.value) scroller.value.scrollTop = 0
}

const visible = (book: DiscoverItem) => !isDismissed(session.value?.dismissals.value, book)
const showBooks = (books: DiscoverItem[]) => books.filter(visible).map(latestBook)
const cards = computed(() => [...(latestFeed.value?.cards ?? []), ...(latestFeed.value?.opened ?? [])])
const personalRows = computed(() => {
  const pinned = new Set(response.value?.pinned.map(({ id }) => id))
  return headers.value
    .filter(({ id, source }) => (source === 'for_you' || source === 'top_picks') && pinned.has(id))
    .map((header) => headerRow(header, response.value?.generatedAt ?? undefined))
})
const latestRows = computed(() =>
  cards.value.map((card) => {
    const row = cardRow(card, view.value !== 'for_you')
    return { ...row, items: showBooks(row.items) }
  }),
)
const firstCataloguePage = computed(() => browse.page.value === 1 && response.value?.page === 1)
const everyoneRow = computed(() => {
  const id = response.value?.everyone?.id
  if (!id || group.value !== 'all' || !firstCataloguePage.value) return null
  const header = headers.value.find((header) => header.id === id)
  return header ? headerRow(header) : null
})
const catalogueRows = computed(() =>
  headers.value
    .filter(({ kind, id }) => kind === 'award' || (kind === 'list' && id !== 'guardian:latest'))
    .map((header) => {
      const row = headerRow(header)
      const stored = cards.value.find(({ id }) => id === row.saveTarget?.id)
      const saved = catalogueSaved.answer.value?.lists?.find(({ id }) => id === row.saveTarget?.id)
      return stored
        ? { ...row, card: stored, matched: row.header?.kind === 'award' ? undefined : stored.matched }
        : saved
          ? { ...row, saveTarget: saved }
          : row
    }),
)
const awardNames = computed(() => {
  const names = new Map<DiscoverAwardId, string>()
  for (const entry of session.value?.awards.catalog.value ?? []) {
    if (response.value?.offered.awards.includes(entry.id)) names.set(entry.id, entry.title)
  }
  for (const id of response.value?.offered.awards ?? []) {
    if (!names.has(id)) names.set(id, t(`recommendations.browse.awards.${id}`))
  }
  return [...names].filter(([id]) => !settings.value?.sourcesOff.includes('awards') && !settings.value?.awardsOff.includes(id))
})
/** The server searches whole lists, the feed's copies only the books they carry, so its answer wins once it is here. */
const searchAnswered = computed(
  () => !!query.value.trim() && normalizeQuery(query.value) === normalizeQuery(String(route.query.q ?? '')) && browse.catalogueReady.value,
)
const groupedRows = computed(() => {
  const inGroup = (row: DiscoverFeedRow) => group.value === 'all' || row.card?.group === group.value
  const answered = new Set(searchAnswered.value ? catalogueRows.value.map(({ saveTarget }) => saveTarget?.id) : [])
  const current = searchRows(
    (firstCataloguePage.value ? latestRows.value : []).filter(
      (row) => row.card?.group && !hasYear(row.card) && inGroup(row) && !answered.has(row.id),
    ),
    query.value,
    true,
  )
  // The feed's own copy of a list puts the books that match the reader's taste first.
  const ranked = new Map(latestRows.value.map((row) => [row.id, row]))
  const shown = new Set(current.map(({ id }) => id))
  const catalogue = ['web', 'clubs'].includes(group.value)
    ? []
    : catalogueRows.value
        .filter(({ header, saveTarget }) => header?.kind === 'award' || (saveTarget && !shown.has(saveTarget.id)))
        .flatMap((row) => {
          if (searchAnswered.value) return [{ ...row, matched: undefined }]
          const list = row.header?.kind === 'list' && row.saveTarget && ranked.get(row.saveTarget.id)
          return list ? searchRows([{ ...list, year: row.year }], query.value, true) : [row]
        })
  return listSections(current, catalogue)
})

const savedBooks = computed<DiscoverFeedRow>(() => ({
  id: 'saved',
  title: t('recommendations.saved.books'),
  items: showBooks(saved.answer.value?.books ?? []).filter(isSaved),
  total: saved.answer.value?.books.length ?? 0,
}))
const sourceKey: Partial<Record<DiscoverLatestCard['source'], DiscoverBrowseSource>> = {
  made_for_you: 'for_you',
  npr: 'npr',
  guardian: 'guardian',
  hardcover: 'hardcover',
  goodreads_choice: 'goodreads',
  award: 'awards',
  book_clubs: 'book_clubs',
}
function cardEnabled(card: DiscoverLatestCard) {
  const key = /^https?:\/\/(www\.)?collider\.com\//.test(card.articleUrl ?? '') ? 'collider' : sourceKey[card.source]
  return (!key || !settings.value?.sourcesOff.includes(key)) && (!card.awardId || !settings.value?.awardsOff.includes(card.awardId))
}
const savedRows = computed(() => {
  const lists = ((savedPage.value > 1 ? savedFirstPage.answer.value : saved.answer.value)?.lists ?? [])
    .filter((card) => isSaved(card) && cardEnabled(card))
    .map((card) => ({ ...cardRow({ ...card, books: showBooks(card.books ?? []) }), allowSavedPersonal: true }))
  return searchRows(
    [...(savedFilter.value !== 'lists' && savedBooks.value.items.length ? [savedBooks.value] : []), ...(savedFilter.value !== 'books' ? lists : [])],
    query.value,
    true,
  )
})
const personalPick = computed(() => {
  const book = snapshot.value?.today?.item
  return book && visible(book) ? latestBook(book) : null
})
const listsPick = computed(() => {
  const pick = latestFeed.value?.pick
  if (!pick || !visible(pick.item)) return null
  const card = cards.value.find(({ id }) => id === pick.cardId)
  const item = latestBook(pick.item)
  if (!card) return null
  return { item, title: card.title }
})
const hero = computed(() => (view.value === 'for_you' ? personalPick.value : view.value === 'lists' ? listsPick.value?.item : null))
const showHero = computed(
  () =>
    !full.value &&
    !query.value.trim() &&
    (view.value !== 'lists' || (group.value === 'all' && firstCataloguePage.value && browse.catalogueReady.value)) &&
    (!!hero.value || (view.value === 'for_you' && !response.value && expectToday.value)),
)
const readyForYou = computed(() => browse.catalogueReady.value && response.value?.page === 1 && (!!latestFeed.value || latest.error.value))
// Mixed once per change of rows, so typing a search only filters.
const mixedForYou = computed(() =>
  mixedRows(
    personalRows.value
      .filter(({ id }) => !tasteRowHidden(id))
      .map((row) => {
        const items = row.items.filter(({ workKey }) => workKey !== personalPick.value?.workKey)
        return { ...row, items, total: Math.max(items.length, row.total - (row.items.length - items.length)) }
      })
      .filter(({ items }) => items.length),
    latestRows.value,
  ),
)
const forYouRows = computed(() => searchRows(mixedForYou.value, query.value, false))

const fullRow = computed(() => {
  if (fullHeader.value) {
    const result = header.response.value?.header
    if (!result) return null
    const row = headerRow({ ...result, items: result.items.filter(visible).map(header.latestBook) })
    const card = cards.value.find(({ id }) => id === row.saveTarget?.id)
    const saved = catalogueSaved.answer.value?.lists?.find(({ id }) => id === row.saveTarget?.id)
    return card ? { ...row, card, matched: row.header?.kind === 'award' ? undefined : card.matched } : saved ? { ...row, saveTarget: saved } : row
  }
  if (fullSaved.value && !saved.answer.value) return null
  if (fullSaved.value) return { ...savedBooks.value, items: searchRows([savedBooks.value], query.value, false)[0]?.items ?? [] }
  const page = latest.card.value
  if (!page) return null
  const forYou = view.value === 'for_you'
  const books = showBooks(listSearch.results.value ?? latest.items.value)
  const row = cardRow({ ...page.card, books }, !forYou)
  return { ...row, allowSavedPersonal: view.value === 'saved' || isSaved(page.card), items: searchRows([row], query.value, false)[0]?.items ?? [] }
})
const fullArticle = computed(() => {
  const article = latestId.value ? latest.card.value?.article : undefined
  if (!article) return undefined
  const needle = query.value.trim()
  const entries = (listSearch.articleEntries.value ?? article.entries).filter((entry) => {
    if ('workKey' in entry) return true
    const book = { title: entry.title, workKey: '', authors: entry.author ? [entry.author] : [], seriesName: entry.series }
    return !isDismissed(session.value?.dismissals.value, book) && (!needle || matchesBook(book, needle))
  })
  return { ...article, entries }
})
const rows = computed(() => (view.value === 'for_you' ? forYouRows.value : savedRows.value))
const ready = computed(() =>
  full.value
    ? !!fullRow.value
    : view.value === 'for_you'
      ? readyForYou.value
      : view.value === 'lists'
        ? browse.catalogueReady.value && (!firstCataloguePage.value || !!latestFeed.value)
        : !!saved.answer.value,
)
const failed = computed(() =>
  full.value
    ? fullHeader.value
      ? header.state.value === 'error' && !header.response.value?.header.items.length
      : fullSaved.value
        ? saved.error.value
        : latest.cardState.value === 'error'
    : view.value === 'for_you'
      ? (browse.fetchError.value && !browse.catalogueReady.value) || (browse.error.value && !response.value)
      : view.value === 'lists'
        ? (browse.fetchError.value && !browse.catalogueReady.value) || (firstCataloguePage.value && latest.error.value && !latestFeed.value)
        : saved.error.value,
)
const missing = computed(
  () => full.value && (fullHeader.value ? header.state.value === 'not-found' : latestId.value && latest.cardState.value === 'not-found'),
)
const notice = computed(() => {
  if (!snapshot.value || view.value !== 'for_you' || full.value || query.value || settings.value?.sourcesOff.includes('for_you')) return null
  if (snapshot.value.restricted) return 'restricted'
  return snapshot.value.personal === 'ready' ? null : snapshot.value.personal
})
const empty = computed(() =>
  full.value
    ? !fullRow.value?.items.length && !fullArticle.value?.entries.some((entry) => !('workKey' in entry))
    : view.value === 'lists'
      ? !everyoneRow.value && !groupedRows.value.length
      : !rows.value.length,
)

watch(
  [latestId, () => positiveInteger(route.query.cardPage) ?? 1, session],
  ([id, page, owner]) => {
    if (id && owner) void latest.open(id, page)
    else latest.close()
  },
  { immediate: true },
)
watch(
  [view, full, session, () => route.active],
  ([tab, expanded, owner, active]) => {
    if (!active) return
    if (owner && tab !== 'saved' && !expanded) latest.ensure()
    if (owner && tab === 'lists' && !owner.awards.catalog.value) void loadAwardCatalog(owner).catch(() => undefined)
  },
  { immediate: true },
)
watch([() => route.name, view], () => {
  localQuery.value = typeof route.query.q === 'string' ? route.query.q : ''
})
// A new build ranks the lists again too.
watch(
  () => response.value?.generatedAt,
  (built, before) => {
    if (built && before !== undefined) latest.refresh()
  },
)
watch(
  [response, latestFeed],
  ([answer, feed]) => {
    const source = answer ?? feed
    if (session.value && source) session.value.restricted.value = source.restricted
    if (answer) rememberToday(user.value?.id, !!answer.today)
  },
  { immediate: true },
)
watch(header.state, (state) => {
  if (state === 'error' && header.response.value?.header.items.length) toast.error(t('recommendations.loadError'))
})
watch(browse.fetchError, (value) => {
  if (value && response.value) toast.error(t('recommendations.loadError'))
})

const visibility = useDocumentVisibility()
let polls = 0
watch(session, () => {
  polls = 0
})
// A hidden feed or a list page has nothing to refresh, so only a feed on screen polls.
watch([response, browse.loading, visibility, browse.canBrowse], ([answer, loading, state, browsing], _, onCleanup) => {
  if (!browsing || answer?.personal !== 'building' || loading || state !== 'visible' || polls >= 12) return
  const timer = setTimeout(() => {
    polls += 1
    browse.refresh()
    latest.refresh()
  }, 15_000)
  onCleanup(() => clearTimeout(timer))
})

async function updateSettings(save: Promise<boolean>) {
  if (await save) {
    latest.reloadAfterUnhide()
    if (onSaved.value || fullSaved.value) saved.refresh()
    if (fullHeader.value) header.refresh()
  } else toast.error(t('recommendations.browse.saveError'))
}
function handleSource(value: DiscoverBrowseSource) {
  void updateSettings(browse.toggleSource(value))
}
function handleAward(value: DiscoverAwardId) {
  void updateSettings(browse.toggleAward(value))
}
function enableSources() {
  void updateSettings(browse.showAllSources())
}
function clearSearch() {
  setSearch('')
}
function handleLibrary(value: number | null) {
  void updateSettings(browse.setLibrary(value))
}
function refreshAfterUnhide() {
  browse.reloadAfterUnhide()
  latest.reloadAfterUnhide()
  if (onSaved.value || fullSaved.value) saved.refresh()
  if (fullHeader.value) header.refresh()
}
function retry() {
  if (full.value) {
    if (fullHeader.value) header.refresh()
    else if (fullSaved.value) saved.refresh()
    else latest.retry()
  } else if (onSaved.value) saved.refresh()
  else {
    browse.reloadAfterUnhide()
    latest.refresh()
  }
}

const loadingBatch = shallowRef(false)
const requestSection = computed<DiscoverSection | null>(() => {
  const row = fullRow.value
  return row ? { id: row.id, title: row.title, kind: 'list', items: row.items } : null
})
const canRequestAll = computed(
  () =>
    canRequest.value &&
    !fullSaved.value &&
    !!requestSection.value &&
    (!!requestableBooks(requestSection.value).length ||
      (!query.value.trim() && Math.max(header.response.value?.pageCount ?? 1, latest.card.value?.pageCount ?? 1) > 1)),
)
const progressLabel = computed(() => (progress.value ? t('recommendations.requestProgress', progress.value) : ''))

const toConfirm = shallowRef<DiscoverSection | null>(null)
const confirmCount = computed(() => (toConfirm.value ? requestableBooks(toConfirm.value).length : 0))
let confirmOpener: HTMLElement | null = null
function cancelRequestAll() {
  toConfirm.value = null
}
function confirmRequestAll() {
  const section = toConfirm.value
  cancelRequestAll()
  if (section) void requestAll(section)
}
function restoreConfirmFocus(event: Event) {
  event.preventDefault()
  if (prompt.value) return
  if (confirmOpener?.isConnected && !confirmOpener.matches(':disabled')) confirmOpener.focus({ preventScroll: true })
  else heading.value?.focus({ preventScroll: true })
  confirmOpener = null
}
watch([session, () => route.fullPath, canRequest], cancelRequestAll)

/** Gathers every page of the list first, so the question names how many books would be requested. */
async function handleRequestAll(event: MouseEvent) {
  const section = requestSection.value
  const owner = session.value
  const location = route.fullPath
  if (!section || !owner || loadingBatch.value || busy.value) return
  confirmOpener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  loadingBatch.value = true
  try {
    const items = new Map(section.items.map((book) => [book.workKey, book]))
    const searching = query.value.trim()
    const latestCard = latestId.value
    const headerId = fullHeader.value && typeof route.params.id === 'string' ? route.params.id : null
    const pages = latestCard ? latest.card.value?.pageCount : headerId ? header.response.value?.pageCount : 1
    for (let page = 1; page <= (pages ?? 1) && (pages ?? 1) > 1; page++) {
      if (!route.active || owner !== session.value || location !== route.fullPath) return
      const result = latestCard
        ? await fetchDiscoverLatestCard(latestCard, page)
        : headerId
          ? await fetchDiscoverHeader(headerId, { page, q: query.value })
          : null
      if (!result) return
      // With a search active only the books it finds are requested, never the rest of the list.
      for (const book of 'header' in result ? result.header.items : [...result.best, ...result.rest]) {
        if (visible(book) && (!searching || matchesBook(book, searching))) items.set(book.workKey, latestBook(book))
      }
    }
    const gathered = { ...section, items: [...items.values()] }
    if (route.active && owner === session.value && location === route.fullPath && requestableBooks(gathered).length) toConfirm.value = gathered
  } catch {
    if (owner === session.value) toast.error(t('recommendations.loadError'))
  } finally {
    loadingBatch.value = false
  }
}

const selected = shallowRef<{ row: DiscoverSection; book: DiscoverItem } | null>(null)
const detail = computed(() => selected.value && latestBook(selected.value.book))
let opener: HTMLElement | null = null
useDiscoverHistory(
  shell,
  picked,
  (trigger) => {
    opener = trigger
    if (trigger) trigger.click()
  },
  scroller,
  ready,
)

function openBook(id: string, book: DiscoverItem, trigger: HTMLElement) {
  const row =
    fullRow.value?.id === id
      ? fullRow.value
      : everyoneRow.value?.id === id
        ? everyoneRow.value
        : [...rows.value, ...groupedRows.value.flatMap(({ rows }) => rows)].find((row) => row.id === id)
  selected.value = { row: { id, kind: row?.personal ? 'for_you' : 'list', title: row?.title ?? book.title, items: row?.items ?? [book] }, book }
  picked.value = { sectionId: id, workKey: book.workKey }
  opener = trigger
}
function openHero(book: DiscoverItem, trigger: HTMLElement) {
  openBook(TODAY_SECTION_ID, book, trigger)
}
function closePanel() {
  selected.value = null
  picked.value = null
}
function restoreFocus() {
  if (opener?.isConnected) opener.focus({ preventScroll: true })
  else heading.value?.focus({ preventScroll: true })
  opener = null
}
function hideBook(book: DiscoverItem) {
  closePanel()
  if (session.value) void dismissBook(session.value, book, snapshot.value ?? undefined)
}
watch([session, view, full], closePanel)
// Discover is kept alive, and an open sheet or question would stay on top of the page the reader went to. Its history
// entry keeps the sheet, so Back opens it again.
onDeactivated(() => {
  leaveReviewsNotice()
  closePanel()
  cancelRequestAll()
})
watch(
  full,
  async (expanded) => {
    if (!expanded) return
    await nextTick()
    shell.value?.querySelector<HTMLElement>('[data-discover-list-back]')?.focus({ preventScroll: true })
  },
  { immediate: true },
)
</script>

<template>
  <div ref="shell" class="flex h-full min-w-0 flex-col">
    <div ref="heading" tabindex="-1" class="shrink-0 outline-none">
      <DiscoverBrowseBar
        v-model:view-mode="mode"
        :q="query"
        :placeholder="placeholder"
        :offered="response?.offered"
        :settings="settings"
        :library-id="browse.library.value"
        :libraries="libraries"
        :scroll-container="scroller"
        @search="setSearch"
        @toggle-source="handleSource"
        @toggle-award="handleAward"
        :show-settings="canOpenDiscoverySettings"
        :picks="picksControls"
        :reserve-picks="picksPlace && picksReserved"
        @toggle-reviews="toggleReviews"
        @toggle-taste="toggleTaste"
        @library="handleLibrary"
        @hidden-changed="refreshAfterUnhide"
      >
        <template #tabs><DiscoverViewSwitch :view="view" @change="showView" /></template>
        <template v-if="filterValues.length" #filters>
          <div role="group" :aria-label="t('recommendations.v14.filter')" class="flex min-w-max items-center gap-0.5">
            <button
              v-for="value in filterValues"
              :key="value"
              type="button"
              :aria-pressed="filter === value"
              class="min-h-8 cursor-pointer rounded-md px-2 text-xs whitespace-nowrap text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:font-semibold aria-pressed:text-foreground max-[699px]:min-h-11"
              @click="changeFilter(value)"
            >
              {{ t(`recommendations.v14.groups.${value}`) }}
            </button>
          </div>
        </template>
      </DiscoverBrowseBar>
    </div>

    <main ref="scroller" data-discover-scroll class="@container/page min-h-0 flex-1 space-y-7 overflow-y-auto pe-1 pb-8 [scrollbar-gutter:stable]">
      <RouterLink v-if="full" :to="returnLocation" custom v-slot="{ href }">
        <a
          :href="href"
          data-discover-list-back
          class="-mb-4 inline-flex min-h-11 items-center gap-1 rounded-md pe-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          @click="back"
        >
          <ChevronLeft :size="16" aria-hidden="true" />
          {{ t('recommendations.v14.back', { tab: feedName }) }}
        </a>
      </RouterLink>
      <DiscoverReviewsNotice
        v-if="reviewsNotice && view === 'for_you' && !full"
        :busy="reviewsBusy"
        @seen="markReviewsNoticeShown"
        @accept="handleReviewsNoticeAccept"
        @decline="handleReviewsNoticeDecline"
      />
      <DiscoverTodayCard
        v-if="showHero"
        :book="hero"
        :list-title="view === 'lists' ? listsPick?.title : undefined"
        :can-request="canRequest"
        :busy="busy"
        :pending="pending"
        @detail="openHero"
        @request="requestBook"
        @dismiss="hideBook"
      />
      <div
        v-if="!full && view === 'lists' && group === 'awards' && awardNames.length"
        class="flex flex-wrap gap-2"
        role="group"
        :aria-label="t('recommendations.v14.groups.awards')"
      >
        <Button
          type="button"
          variant="outline"
          :aria-pressed="!award"
          class="h-auto min-h-11 px-3 text-xs font-normal aria-pressed:border-primary aria-pressed:text-primary"
          @click="clearAward"
        >
          {{ t('recommendations.v14.allAwards') }}
        </Button>
        <Button
          v-for="[id, name] in awardNames"
          :key="id"
          type="button"
          variant="outline"
          :aria-pressed="award === id"
          class="h-auto min-h-11 px-3 text-xs font-normal aria-pressed:border-primary aria-pressed:text-primary"
          @click="changeAward(id)"
        >
          {{ name }}
        </Button>
      </div>
      <LoadErrorPanel v-if="failed" :message="t('recommendations.loadError')" @retry="retry" />
      <EmptyState v-else-if="missing" icon="compass" :title="t('recommendations.browse.listNotFound')" role="alert" />
      <EmptyState v-else-if="allSourcesOff && !full && view === 'for_you'" icon="compass" :title="t('recommendations.browse.allSourcesOff')">
        <template #actions
          ><button type="button" class="min-h-11 rounded-md border border-border px-3 text-sm hover:bg-muted" @click="enableSources">
            {{ t('recommendations.browse.showAllSources') }}
          </button></template
        >
      </EmptyState>
      <div v-else-if="!ready && session" role="status" class="space-y-7">
        <span class="sr-only">{{ t('recommendations.loading') }}</span>
        <div v-for="index in 2" :key="index" aria-hidden="true">
          <span class="mb-3 block h-4 w-40 rounded bg-muted" />
          <div class="flex overflow-hidden" :style="{ gap: `${gridGap}px` }">
            <DiscoverCard
              v-for="card in 8"
              :key="card"
              shape="row"
              :style="{ width: `${portraitCoverSize}px` }"
              :can-request="false"
              :busy="false"
              :pending="null"
            />
          </div>
        </div>
      </div>
      <template v-else-if="ready">
        <EmptyState
          v-if="notice"
          icon="compass"
          :title="t(`recommendations.states.${notice}.title`)"
          :hint="t(`recommendations.states.${notice}.hint`)"
        >
          <template v-if="notice === 'source_off' && canManageSettings" #actions>
            <RouterLink
              :to="{ name: 'settings-metadata-providers' }"
              class="inline-flex min-h-11 items-center rounded-md border border-input px-4 text-sm hover:bg-muted"
              >{{ t('recommendations.providerSettings') }}</RouterLink
            >
          </template>
        </EmptyState>
        <EmptyState
          v-if="empty && !notice && !listSearch.loading.value && !listSearch.error.value"
          icon="compass"
          :title="
            query.trim() ? t('recommendations.browse.searchEmpty', { query }) : t(onSaved ? 'recommendations.saved.empty' : 'recommendations.empty')
          "
        >
          <template v-if="query.trim()" #actions
            ><button type="button" class="min-h-11 rounded-md border border-border px-3 text-sm hover:bg-muted" @click="clearSearch">
              {{ t('recommendations.browse.clearSearch') }}
            </button></template
          >
        </EmptyState>
        <template v-if="full">
          <DiscoverHeaderSection
            v-if="fullRow && !tasteRowHidden(fullRow.id)"
            :row="fullRow"
            :view-mode="mode"
            :row-density="tableDensity"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            full
            @detail="openBook"
            @request="requestBook"
            @hide-taste="handleHideTaste"
            :article-books="fullArticle"
            :article-book-requested="articleBookRequested"
            @request-article-book="requestArticleBook"
          >
            <template #actions>
              <Button
                v-if="canRequestAll"
                type="button"
                variant="outline"
                size="sm"
                :disabled="busy || loadingBatch"
                class="text-xs [@media(pointer:coarse)]:min-h-11"
                @click="handleRequestAll"
              >
                {{ t('recommendations.v14.requestAll') }}
              </Button>
            </template>
          </DiscoverHeaderSection>
          <p v-if="progressLabel" role="status" class="text-sm text-muted-foreground">{{ progressLabel }}</p>
          <DiscoverPager
            v-if="fullHeader && header.response.value"
            :page="header.response.value.page"
            :page-count="header.response.value.pageCount"
            @page="handleHeaderPage"
          />
          <p v-if="listSearch.loading.value" role="status" class="text-sm text-muted-foreground">{{ t('recommendations.loading') }}</p>
          <LoadErrorPanel v-if="listSearch.error.value" :message="t('recommendations.loadError')" @retry="listSearch.retry" />
          <DiscoverPager
            v-if="latestId && latest.card.value && !query.trim()"
            :page="latest.card.value.page"
            :page-count="latest.card.value.pageCount"
            @page="handleLatestPage"
          />
        </template>
        <template v-else-if="view === 'lists'">
          <DiscoverHeaderSection
            v-if="everyoneRow"
            :row="everyoneRow"
            :to="showAll(everyoneRow)"
            :view-mode="mode"
            :row-density="tableDensity"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            @detail="openBook"
            @request="requestBook"
          />
          <section v-for="section in groupedRows" :key="section.name" :data-discover-group="section.name" class="space-y-5">
            <h2 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {{ typeof section.name === 'number' ? section.name : t(`recommendations.v14.groups.${section.name}`) }}
            </h2>
            <DiscoverHeaderSection
              v-for="row in section.rows"
              :key="row.id"
              :row="row"
              :to="showAll(row)"
              :view-mode="mode"
              :row-density="tableDensity"
              :can-request="canRequest"
              :busy="busy"
              :pending="pending"
              @detail="openBook"
              @request="requestBook"
            />
          </section>
          <DiscoverPager
            v-if="response && ['all', 'awards', 'readers', 'critics'].includes(group)"
            :page="response.page"
            :page-count="response.pageCount"
            @page="handleCataloguePage"
          />
        </template>
        <template v-else>
          <DiscoverHeaderSection
            v-for="(row, index) in rows"
            :key="row.id"
            :row="row"
            :to="showAll(row)"
            :eager="index === 0"
            @hide-taste="handleHideTaste"
            :view-mode="mode"
            :row-density="tableDensity"
            :can-request="canRequest"
            :busy="busy"
            :pending="pending"
            @detail="openBook"
            @request="requestBook"
          />
          <DiscoverRateStrip v-if="view === 'for_you' && rateBooks.length && !query" :books="rateBooks" @submit="submit" />
          <LoadErrorPanel
            v-if="view === 'for_you' && latest.error.value && !latestFeed"
            :message="t('recommendations.loadError')"
            @retry="latest.refresh"
          />
        </template>
        <DiscoverPager
          v-if="(fullSaved || onSaved) && saved.answer.value && savedFilter !== 'lists'"
          :page="saved.answer.value.page"
          :page-count="saved.answer.value.pageCount"
          @page="handleSavedPage"
        />
      </template>
    </main>

    <DiscoverPanel
      :section="selected?.row ?? null"
      :detail="detail"
      :can-request="canRequest"
      :busy="busy"
      :pending="pending"
      @close="closePanel"
      @restore-focus="restoreFocus"
      @request="requestBook"
      @dismiss="hideBook"
    />
    <ConfirmDialog
      :open="!!toConfirm"
      :title="t('recommendations.confirmTitle', { count: confirmCount })"
      :description="t('recommendations.confirmDescription')"
      :confirm-label="t('bookRequests.search.request')"
      :confirm-disabled="!confirmCount || busy"
      :destructive="false"
      @confirm="confirmRequestAll"
      @cancel="cancelRequestAll"
      @close-auto-focus="restoreConfirmFocus"
    />
    <DiscoverDestinationDialog v-if="prompt" :prompt="prompt" @confirm="saveDestinations" @cancel="cancelDestinations" />
  </div>
</template>
