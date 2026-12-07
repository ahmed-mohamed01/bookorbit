<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Maximize2, Minus, Plus } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useConstellationView } from '../composables/useConstellationView'
import { buildConstellation, CONSTELLATION_HEIGHT, CONSTELLATION_WIDTH, type ConstellationEdge, type ConstellationStar } from '../lib/constellation'
import { fitBox, followMove, spreadWeb, starWeb, touches, WHOLE_MAP, webBox } from '../lib/constellation-focus'
import { LABEL_SIZE, labelRoom, placeLabels } from '../lib/constellation-labels'
import { entityKindColor, entityKindIcon } from '../lib/entity-kind-icon'
import { entityGroup, type StoryGuideView } from '../lib/story-guide-view'
import type { ProfileCard } from '../lib/story-guide-card'
import StoryGuideFactInfo from './StoryGuideFactInfo.vue'
import { asSentence } from '../lib/as-sentence'
import StoryGuideMentionText from './StoryGuideMentionText.vue'
import { provideMentionLinks } from '../composables/useMentionLinks'

const props = defineProps<{ view: StoryGuideView; percent: string }>()
const emit = defineEmits<{ open: [key: string] }>()
const { t } = useI18n()

/** The faint ring around a star, as a multiple of its radius; it is also what a click or tap hits. */
const HALO = 2.4
const ZOOM_BUTTON =
  'grid size-8 place-items-center hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-40'

const showLinks = ref(true)
const selection = ref<string | null>(null)
const graph = computed(() => buildConstellation(props.view))
const hasLinks = computed(() => graph.value.links.length > 0)
const selected = computed(() => (selection.value === null ? undefined : graph.value.byKey.get(selection.value)))
const links = computed(() => (showLinks.value ? graph.value.links : []))
const web = computed(() => (selection.value === null ? null : starWeb(graph.value, selection.value, links.value)))
const secondEdges = computed(() =>
  (web.value?.second ?? []).flatMap(({ key, via, star }) => {
    const a = graph.value.byKey.get(via)
    const b = graph.value.byKey.get(star)
    return a && b ? [{ key, a, b }] : []
  }),
)
const isConnected = (edge: ConstellationEdge) => selection.value !== null && touches(edge, selection.value)
const selectedTies = computed(() => graph.value.ties.filter(isConnected))
const selectedLinks = computed(() => links.value.filter(isConnected))
const selectedCard = computed(() => selected.value?.entity.card)
const selectedDescription = computed<ProfileCard['intro'] | undefined>(() => {
  const card = selectedCard.value
  return card?.hasIntro ? card.intro : (card?.intro ?? selected.value?.entity.profiles[0])
})
const selectedNow = computed(() => (selected.value?.entity.lastSeen ? null : selectedCard.value?.now))

const colors = { people: 'fill-star-highlight', places: 'fill-info', terms: 'fill-muted-foreground' } as const

const map = ref<SVGSVGElement | null>(null)
const {
  pixels,
  camera,
  unitsPerScreenPixel,
  transform,
  canZoomIn,
  canZoomOut,
  positionOf,
  moveTo,
  sendStarsHome,
  zoomIn,
  zoomOut,
  showWholeMap,
  wasDragged,
  handlePointerDown,
  handlePointerMove,
  handlePointerUp,
  handlePointerLeave,
  handleWheel,
} = useConstellationView(map, graph)

/** Map units per screen pixel for lines: a narrow map thins them like the rest of it, never below half. */
const lineUnits = computed(() => {
  const shrink = pixels.value > 0 ? pixels.value / CONSTELLATION_WIDTH : 1
  return Math.min(1, Math.max(0.5, shrink)) * unitsPerScreenPixel.value
})
/** Stars grow a little as the map zooms; names and lines keep their size. */
const starGrow = computed(() => Math.sqrt(camera.value.scale))
const dash = computed(() => `${4 * lineUnits.value} ${5 * lineUnits.value}`)

function tieWidth(weight: number) {
  return Math.min(5.5, 1.2 + Math.log2(weight + 1) * 1.1) * lineUnits.value
}

function linkWidth(weight: number) {
  return Math.max(Math.min(2, 0.6 + weight * 1.4) * lineUnits.value, unitsPerScreenPixel.value)
}

function starRadius(star: ConstellationStar) {
  return star.radius * starGrow.value * unitsPerScreenPixel.value
}

/** The pick's own web is lit, stars one tie further a little less, the rest dimmed. */
function starOpacity(star: ConstellationStar) {
  if (!web.value) return 1
  if (web.value.near.has(star.entity.key)) return 1
  return web.value.lit.has(star.entity.key) ? 0.7 : 0.25
}

/** Names in rank order, the pick's web first, then stars one tie further, then the rest. */
const labels = computed(() => {
  const near = web.value?.near
  const lit = web.value?.lit
  const rank = (star: ConstellationStar) => {
    const key = star.entity.key
    if (key === selection.value) return 0
    return near?.has(key) ? 1 : lit?.has(key) ? 2 : 3
  }
  const ordered = [...graph.value.stars]
    .sort((a, b) => rank(a) - rank(b))
    .map((star) => ({ key: star.entity.key, name: star.entity.name, ...positionOf(star), radius: starRadius(star) }))
  return placeLabels(ordered, camera.value, unitsPerScreenPixel.value, selection.value)
})
const stars = computed(() => graph.value.stars.map((star) => ({ star, label: labels.value.get(star.entity.key) })))

function focus(key: string | null) {
  selection.value = key
  if (!web.value) {
    moveTo(new Map(), WHOLE_MAP)
    return
  }
  const targets = spreadWeb(graph.value, web.value)
  const names = [...targets.keys()].map((starKey) => graph.value.byKey.get(starKey)?.entity.name ?? '')
  moveTo(targets, fitBox(webBox(graph.value, targets), pixels.value, labelRoom(names, pixels.value)))
}

/** Puts the pick's web where it now belongs at once, with the camera at `view`. */
function respread(view = camera.value) {
  if (web.value) moveTo(spreadWeb(graph.value, web.value), view, true)
  else sendStarsHome()
}

// The cut moves on every page turn and a star's spot follows its rank, so a rebuilt map keeps the reader's zoom and,
// while its star is still there, the pick, panned along with it.
watch(graph, (next, previous) => {
  const key = selection.value
  const from = key === null ? undefined : previous.byKey.get(key)
  const to = key === null ? undefined : next.byKey.get(key)
  if (key !== null && !to) selection.value = null
  respread(from && to ? followMove(camera.value, from, to) : camera.value)
})
watch(showLinks, () => respread())

function toggle(key: string) {
  focus(selection.value === key ? null : key)
}

/** A click that ends a drag of the map does not pick the star under it. */
function select(key: string) {
  if (!wasDragged()) toggle(key)
}

function clear() {
  focus(null)
}

function showEverything() {
  if (selection.value !== null) clear()
  else showWholeMap()
}

function open() {
  if (selected.value) emit('open', selected.value.entity.key)
}

function openEntry(key: string) {
  emit('open', key)
}

provideMentionLinks(() => (selected.value ? { view: props.view, self: selected.value.entity.key, open: openEntry } : null))

function handleBackgroundClick() {
  if (!wasDragged() && selection.value !== null) clear()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && selection.value !== null) clear()
}
</script>

<template>
  <div class="@container space-y-3" @keydown="handleKeydown">
    <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 class="text-base font-semibold">{{ t('book.detail.storyGuideTab.sections.constellation') }}</h2>
      <span class="text-xs tabular-nums text-muted-foreground">{{
        t('book.detail.storyGuideTab.graphAside', { stars: graph.stars.length, ties: graph.ties.length, percent })
      }}</span>
    </header>
    <div class="grid gap-3 @3xl:grid-cols-[minmax(0,1fr)_17rem] @3xl:items-start">
      <section class="min-w-0 overflow-hidden rounded-xl border border-border bg-background">
        <div class="relative">
          <svg
            ref="map"
            :viewBox="`0 0 ${CONSTELLATION_WIDTH} ${CONSTELLATION_HEIGHT}`"
            class="block w-full cursor-grab select-none active:cursor-grabbing"
            :class="canZoomOut ? 'touch-none' : 'touch-pan-y'"
            role="group"
            :aria-label="t('book.detail.storyGuideTab.sections.constellation')"
            data-testid="story-guide-map"
            @pointerdown="handlePointerDown"
            @pointermove="handlePointerMove"
            @pointerup="handlePointerUp"
            @pointercancel="handlePointerUp"
            @pointerleave="handlePointerLeave"
            @lostpointercapture="handlePointerUp"
            @wheel="handleWheel"
          >
            <rect :width="CONSTELLATION_WIDTH" :height="CONSTELLATION_HEIGHT" fill="transparent" @click="handleBackgroundClick" />
            <g :transform="transform">
              <line
                v-for="edge in links"
                :key="edge.key"
                :x1="positionOf(edge.a).x"
                :y1="positionOf(edge.a).y"
                :x2="positionOf(edge.b).x"
                :y2="positionOf(edge.b).y"
                :stroke-dasharray="dash"
                :stroke-width="linkWidth(edge.weight)"
                class="pointer-events-none stroke-muted-foreground/45"
                :class="{ 'opacity-15': selected && !isConnected(edge) }"
              />
              <line
                v-for="edge in graph.ties"
                :key="edge.key"
                :x1="positionOf(edge.a).x"
                :y1="positionOf(edge.a).y"
                :x2="positionOf(edge.b).x"
                :y2="positionOf(edge.b).y"
                :stroke-width="tieWidth(edge.weight)"
                class="pointer-events-none stroke-primary/55"
                :class="{ 'opacity-15': selected && !isConnected(edge) }"
              />
              <line
                v-for="edge in secondEdges"
                :key="`second-${edge.key}`"
                :x1="positionOf(edge.a).x"
                :y1="positionOf(edge.a).y"
                :x2="positionOf(edge.b).x"
                :y2="positionOf(edge.b).y"
                :stroke-width="1.2 * lineUnits"
                class="pointer-events-none stroke-primary/30"
                data-testid="story-guide-second-tie"
              />
              <g
                v-for="{ star, label } in stars"
                :key="star.entity.key"
                role="button"
                tabindex="0"
                class="group cursor-pointer outline-none"
                :opacity="starOpacity(star)"
                :aria-label="star.entity.name"
                :aria-pressed="selected === star"
                @click="select(star.entity.key)"
                @keydown.enter.prevent="toggle(star.entity.key)"
                @keydown.space.prevent="toggle(star.entity.key)"
              >
                <circle
                  :cx="positionOf(star).x"
                  :cy="positionOf(star).y"
                  :r="starRadius(star) * HALO"
                  fill-opacity="0.15"
                  :class="colors[entityGroup(star.entity.kind)]"
                />
                <circle
                  :cx="positionOf(star).x"
                  :cy="positionOf(star).y"
                  :r="starRadius(star)"
                  :stroke-width="2 * unitsPerScreenPixel"
                  :class="[colors[entityGroup(star.entity.kind)], selected === star ? 'stroke-foreground' : 'group-focus-visible:stroke-foreground']"
                />
                <text
                  v-if="label"
                  :x="label.x"
                  :y="label.y"
                  :text-anchor="label.anchor"
                  :font-size="LABEL_SIZE * unitsPerScreenPixel"
                  class="pointer-events-none fill-foreground"
                >
                  {{ star.entity.name }}
                </text>
              </g>
            </g>
          </svg>
          <div class="absolute end-2 top-2 flex flex-col overflow-hidden rounded-lg border border-border bg-card/90 shadow-sm backdrop-blur">
            <button
              type="button"
              :class="ZOOM_BUTTON"
              :disabled="!canZoomIn"
              :aria-label="t('book.detail.storyGuideTab.zoomIn')"
              data-testid="story-guide-zoom-in"
              @click="zoomIn"
            >
              <Plus class="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="border-t border-border"
              :class="ZOOM_BUTTON"
              :disabled="!canZoomOut"
              :aria-label="t('book.detail.storyGuideTab.zoomOut')"
              @click="zoomOut"
            >
              <Minus class="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="border-t border-border"
              :class="ZOOM_BUTTON"
              :disabled="!canZoomOut && !selected"
              :aria-label="t('book.detail.storyGuideTab.wholeMap')"
              @click="showEverything"
            >
              <Maximize2 class="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div class="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          <span v-for="(color, kind) in colors" :key="kind" class="inline-flex items-center gap-1.5">
            <svg viewBox="0 0 8 8" class="size-2" aria-hidden="true"><circle cx="4" cy="4" r="4" :class="color" /></svg>
            {{ t(`book.detail.storyGuideTab.groups.${kind}`) }}
          </span>
          <span v-if="graph.ties.length" class="inline-flex items-center gap-1.5"
            ><span class="w-4 border-t-2 border-primary/55" />{{ t('book.detail.storyGuideTab.tie') }}</span
          >
          <span v-if="secondEdges.length" class="inline-flex items-center gap-1.5"
            ><span class="w-4 border-t border-primary/30" />{{ t('book.detail.storyGuideTab.throughTie') }}</span
          >
          <span v-if="hasLinks" class="inline-flex items-center gap-1.5"
            ><span class="w-4 border-t border-dashed border-muted-foreground" />{{ t('book.detail.storyGuideTab.together') }}</span
          >
        </div>
      </section>
      <section class="space-y-3 rounded-xl @3xl:sticky @3xl:top-4 border border-border bg-card p-3.5 text-sm" data-testid="story-guide-map-card">
        <template v-if="selected">
          <div>
            <p class="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <component
                :is="entityKindIcon(selected.entity.kind)"
                class="size-3 shrink-0"
                :class="entityKindColor(selected.entity.kind)"
                aria-hidden="true"
              />
              {{ t(`book.detail.storyGuideTab.kinds.${selected.entity.kind}`, t('book.detail.storyGuideTab.kinds.term')) }}
            </p>
            <h3 class="text-base font-semibold break-words">{{ selected.entity.name }}</h3>
          </div>
          <p class="max-w-prose">
            <template v-if="selectedDescription?.lead">
              <StoryGuideMentionText :text="selectedDescription.lead.text" /><StoryGuideFactInfo :info="selectedDescription.lead.info" />{{ ' ' }}
            </template>
            <StoryGuideMentionText v-if="selectedDescription" :text="selectedDescription.text" />
            <template v-else>{{ t('book.detail.storyGuideTab.noProfile') }}</template>
            <StoryGuideFactInfo v-if="selectedDescription?.info" :info="selectedDescription.info" />
          </p>
          <p v-if="selectedCard?.role" class="text-xs text-muted-foreground" data-testid="story-guide-map-role">
            <StoryGuideMentionText :text="selectedCard.role" /><StoryGuideFactInfo v-if="selectedCard.roleInfo" :info="selectedCard.roleInfo" />
          </p>
          <div v-if="selectedNow" class="rounded-e-md border-s-2 border-primary bg-primary/10 px-3 py-2" data-testid="story-guide-map-now">
            <p class="text-[11px] font-semibold text-primary">
              {{ t('book.detail.storyGuideTab.profile.now', { chapter: view.chapterTitle(selectedNow.s) }) }}
            </p>
            <p v-if="selectedNow.text" class="mt-0.5 text-[13px]/[1.5]">
              <StoryGuideMentionText :text="selectedNow.text" /><StoryGuideFactInfo v-if="selectedNow.info" :info="selectedNow.info" />
            </p>
            <ul v-if="selectedNow.events.length" class="mt-1 list-disc space-y-0.5 ps-4 text-xs text-muted-foreground">
              <li v-for="event in selectedNow.events" :key="event.id"><StoryGuideMentionText :text="asSentence(event.text)" /></li>
            </ul>
          </div>
          <p class="text-xs text-muted-foreground">
            {{ t('book.detail.storyGuideTab.connections', { ties: selectedTies.length, links: selectedLinks.length }) }}
          </p>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="rounded-md border border-input bg-background px-2.5 py-1 text-xs hover:bg-muted" @click="open">
              {{ t('book.detail.storyGuideTab.open') }}
            </button>
            <button type="button" class="rounded-md px-2.5 py-1 text-xs hover:bg-muted" @click="clear">
              {{ t('book.detail.storyGuideTab.clear') }}
            </button>
          </div>
        </template>
        <template v-else>
          <h3 class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {{ t('book.detail.storyGuideTab.graphHelpTitle') }}
          </h3>
          <p class="max-w-prose">{{ t('book.detail.storyGuideTab.graphHelp', { percent }) }}</p>
          <p class="text-xs text-muted-foreground">{{ t('book.detail.storyGuideTab.mapHelp') }}</p>
        </template>
        <label v-if="hasLinks" class="flex items-start gap-2 border-t border-border pt-2.5 text-xs">
          <input v-model="showLinks" type="checkbox" class="mt-0.5 accent-primary" />
          {{ t('book.detail.storyGuideTab.toggleLinks') }}
        </label>
      </section>
    </div>
  </div>
</template>
