<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowLeft, Loader2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import { useModal } from '@/composables/useModal'
import { provideStoryGuideInfoBoxes } from '../composables/useStoryGuideInfoBoxes'
import { provideStoryGuidePeek, provideStoryGuidePlaceOpener } from '../composables/useStoryGuidePeek'
import { usePagedEntities } from '../composables/usePagedEntities'
import { ENTITY_GROUPS } from '../lib/story-guide-search'
import type { EntityGroup, StoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntityCard from './StoryGuideEntityCard.vue'
import StoryGuideEntityDetail from './StoryGuideEntityDetail.vue'
import StoryGuideEntityMeta from './StoryGuideEntityMeta.vue'

const props = defineProps<{
  view: StoryGuideView | null
  bookId: number
  fileId: number
  guideFileId: number
  position?: number
  loading: boolean
  error: boolean
}>()
const emit = defineEmits<{ close: []; jump: [cfi: string]; retry: [] }>()
const { t } = useI18n()
const query = ref('')
const group = ref<EntityGroup>('people')
const history = ref<string[]>([])
const drawer = ref<HTMLElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const backButton = ref<HTMLButtonElement | null>(null)
const list = ref<HTMLElement | null>(null)
const { matching, shown, hasMore, showMore } = usePagedEntities(
  () => props.view,
  () => group.value,
  () => query.value,
  40,
)

const entity = computed(() => {
  const key = history.value.at(-1)
  return key && !props.error ? props.view?.byKey.get(key) : undefined
})

watch(
  () => props.view,
  (view) => {
    if (!view) return
    const kept = history.value.filter((key) => view.byKey.has(key))
    if (kept.length !== history.value.length) history.value = kept.filter((key, index) => key !== kept[index - 1])
  },
)

useModal({ container: drawer, initialFocus: search, onClose: close, disabled: provideStoryGuideInfoBoxes() })

provideStoryGuidePeek(() => ({ bookId: props.bookId, fileId: props.guideFileId, position: props.position }))
provideStoryGuidePlaceOpener(openPlace)

function openPlace(to: RouteLocationRaw) {
  if (typeof to !== 'object' || !('params' in to) || Number(to.params?.fileId) !== props.fileId) return false
  const cfi = to.query?.cfi
  if (typeof cfi !== 'string') return false
  emit('jump', cfi)
  return true
}

async function openEntry(key: string) {
  history.value = [...history.value, key]
  await nextTick()
  backButton.value?.focus()
}

async function goBack() {
  const left = history.value.at(-1)
  history.value = history.value.slice(0, -1)
  await nextTick()
  if (history.value.length) backButton.value?.focus()
  else (list.value?.querySelector<HTMLElement>(`[data-entity-key="${CSS.escape(left ?? '')}"]`) ?? search.value)?.focus()
}

function selectGroup(name: EntityGroup) {
  group.value = name
}

function close() {
  emit('close')
}

function retry() {
  emit('retry')
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex justify-end">
    <button class="flex-1" tabindex="-1" :aria-label="t('common.close')" data-testid="story-guide-reader-scrim" @click="close" />
    <section
      ref="drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="t('book.detail.storyGuideTab.reader.title')"
      class="flex h-full w-[19rem] flex-col border-l border-border bg-card text-card-foreground shadow-2xl sm:w-[20rem] md:w-[21.5rem] lg:w-[22.5rem]"
    >
      <header class="flex items-start gap-2 border-b border-border p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button
          v-if="entity && view"
          ref="backButton"
          type="button"
          class="-ms-1 rounded-md p-1.5 hover:bg-muted"
          :aria-label="t('book.detail.storyGuideTab.reader.back')"
          data-testid="story-guide-reader-back"
          @click="goBack"
        >
          <ArrowLeft class="size-4" aria-hidden="true" />
        </button>
        <div class="min-w-0 flex-1 py-0.5">
          <template v-if="entity && view">
            <h2 class="font-semibold break-words">{{ entity.name }}</h2>
            <StoryGuideEntityMeta :entity="entity" :view="view" />
          </template>
          <h2 v-else class="font-semibold">{{ t('book.detail.storyGuideTab.reader.title') }}</h2>
        </div>
        <span
          v-if="view && loading"
          role="status"
          class="p-1.5 text-muted-foreground"
          :aria-label="t('book.detail.storyGuideTab.reader.updating')"
          data-testid="story-guide-reader-updating"
        >
          <Loader2 class="size-4 animate-spin" aria-hidden="true" />
        </span>
        <button
          type="button"
          class="rounded-md p-1.5 hover:bg-muted"
          :aria-label="t('common.close')"
          data-testid="story-guide-reader-close"
          @click="close"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </header>

      <div v-if="error" role="alert" class="space-y-2 p-3 text-sm">
        <p>{{ t('book.detail.storyGuideTab.reader.failed') }}</p>
        <button
          type="button"
          class="rounded-md border border-input bg-background px-3 py-1.5 hover:bg-muted"
          data-testid="story-guide-reader-retry"
          @click="retry"
        >
          {{ t('book.detail.storyGuideTab.reader.retry') }}
        </button>
      </div>
      <template v-else-if="view">
        <StoryGuideEntityDetail v-if="entity" :key="entity.key" :entity="entity" :view="view" @open="openEntry" />
        <div v-show="!entity" class="flex min-h-0 flex-1 flex-col">
          <div class="space-y-2 border-b border-border p-3">
            <input
              ref="search"
              v-model="query"
              type="search"
              maxlength="200"
              :aria-label="t('book.detail.storyGuideTab.reader.search')"
              :placeholder="t('book.detail.storyGuideTab.reader.search')"
              class="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
            />
            <div
              class="flex rounded-lg border border-border bg-background p-0.5"
              role="group"
              :aria-label="t('book.detail.storyGuideTab.kindsLabel')"
              data-testid="story-guide-reader-groups"
            >
              <button
                v-for="name in ENTITY_GROUPS"
                :key="name"
                type="button"
                class="inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap"
                :class="group === name ? 'bg-muted font-semibold' : 'text-muted-foreground hover:bg-muted/60'"
                :aria-pressed="group === name"
                @click="selectGroup(name)"
              >
                {{ t(`book.detail.storyGuideTab.groups.${name}`) }}
                <span class="font-normal tabular-nums text-muted-foreground">{{ matching[name].length }}</span>
              </button>
            </div>
          </div>
          <div
            ref="list"
            class="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            data-testid="story-guide-reader-list"
          >
            <StoryGuideEntityCard
              v-for="item in shown"
              :key="item.key"
              class="w-full"
              :data-entity-key="item.key"
              :entity="item"
              :since="view.chapterTitle(item.firstSeen)"
              :query="query"
              @open="openEntry"
            />
            <p v-if="!shown.length" class="text-sm text-muted-foreground">{{ t('book.detail.storyGuideTab.noNames') }}</p>
            <button
              v-else-if="hasMore"
              type="button"
              class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm hover:bg-muted"
              data-testid="story-guide-reader-more"
              @click="showMore"
            >
              {{ t('book.detail.storyGuideTab.reader.more') }}
            </button>
          </div>
        </div>
      </template>
      <p v-else role="status" class="p-3 text-sm text-muted-foreground">{{ t('book.detail.storyGuideTab.loading') }}</p>
    </section>
  </div>
</template>
