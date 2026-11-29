<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { AudioLines, ChevronDown, Headphones, LoaderCircle, Pause, Play } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useMediaOverlay } from '../composables/useMediaOverlay'
import { installNarrationSleepWatchers } from '../composables/useNarrationSleep'
import { useNarrationDockPosition } from '../composables/useNarrationDockPosition'
import { useNarrationDockLayout } from '../composables/useNarrationDockLayout'
import { useNarrationDockClearance } from '../composables/useNarrationDockClearance'
import { useNarrationOutsideReader } from '../composables/useNarrationOutsideReader'
import { useNarrationReaderLayer } from '../composables/useNarrationReaderLayer'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'
import CoverFill from '@/features/book/components/CoverFill.vue'
import MediaOverlayDetachedChips from './MediaOverlayDetachedChips.vue'
import MediaOverlayFullPlayer from './MediaOverlayFullPlayer.vue'

const collapsed = ref(true)

const { t } = useI18n()
const { isActive, isPlaying, isWaitingForAudio, isDetached, isBackground, isAwaitingPlay, currentBook, error, toggle } = useMediaOverlay()
const toggleLabel = computed(() => {
  if (isWaitingForAudio.value) return t('reader.narration.buffering')
  return isPlaying.value ? t('reader.narration.pause') : t('reader.narration.play')
})
const { isReaderFooterVisible } = useTtsMiniPlayerUi()
installNarrationSleepWatchers()

const expandedRoot = ref<HTMLElement | null>(null)
const openButton = ref<HTMLButtonElement | null>(null)

const positionClass = useNarrationDockPosition()
const isOutsideReader = useNarrationOutsideReader()
const readerLayer = useNarrationReaderLayer()
const {
  side,
  canDrag,
  canMinimise,
  isMini,
  anchorClass,
  transformOrigin,
  dragStyle,
  frameCursorClass,
  setMini,
  handlePointerDown,
  handleClickCapture,
} = useNarrationDockLayout()

// Inside a reader the pill stays off the page while the toolbars are hidden, so nothing covers the
// text. It comes back with the toolbars, and on its own when the reader has moved away from the
// narrated sentence, playback failed, or a reloaded reader is waiting for play, since those need
// acting on.
const surface = computed(() => {
  if (!isActive.value) return null
  if (!collapsed.value) return 'full'
  if (isMini.value && !error.value) return 'mini'
  return isOutsideReader.value || isAwaitingPlay.value || isReaderFooterVisible.value || isDetached.value || error.value ? 'pill' : null
})

watch(isActive, (active) => {
  if (active) collapsed.value = true
})

watch(isBackground, (background) => {
  if (background) collapsed.value = true
})

useNarrationDockClearance(surface, side, canDrag)

function handleCollapseToMini() {
  setMini(true)
}

function handleExpandFromMini() {
  setMini(false)
}

async function expand() {
  collapsed.value = false
  await nextTick()
  expandedRoot.value?.querySelector<HTMLElement>('[data-narration-minimise]')?.focus()
}

function collapse() {
  collapsed.value = true
}

// Only an explicit minimise hands focus back to the pill; a tap elsewhere keeps focus where it landed.
async function minimise() {
  collapse()
  await nextTick()
  openButton.value?.focus()
}

// Menus opened from the full player render in a portal outside it and are modal: while one is
// open the page stops taking pointer events, so a tap anywhere else lands on the root element and
// only closes the menu.
function handleDocumentPointerDown(event: PointerEvent) {
  const target = event.target as Element | null
  if (expandedRoot.value?.contains(target) || document.querySelector('[role="menu"]')) return
  collapse()
}

// Capture phase runs before the open menu's own Escape handler removes it, so Escape closes the
// menu first and the player only on the next press.
function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || document.querySelector('[role="menu"]')) return
  void minimise()
}

// Taps on the book page land inside the reader iframe and never reach this document. The reader
// relays each one as a `foliate-click` message; focus moving into a newly loaded chapter frame
// sends none, so a chapter change does not read as a tap outside.
function handleReaderMessage(event: MessageEvent) {
  if (event.origin !== window.location.origin || event.data?.type !== 'foliate-click') return
  collapse()
}

function addOutsideListeners() {
  document.addEventListener('pointerdown', handleDocumentPointerDown, true)
  document.addEventListener('keydown', handleDocumentKeydown, true)
  window.addEventListener('message', handleReaderMessage)
}

function removeOutsideListeners() {
  document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
  document.removeEventListener('keydown', handleDocumentKeydown, true)
  window.removeEventListener('message', handleReaderMessage)
}

watch(
  () => isActive.value && !collapsed.value,
  (listening) => {
    if (listening) addOutsideListeners()
    else removeOutsideListeners()
  },
)

onBeforeUnmount(removeOutsideListeners)

// Both surfaces are anchored at the same bottom point (centre, or the side the pill was moved to),
// so scaling each from there while they cross-fade reads as the pill stretching into the player and
// the player shrinking back into the pill.
const PILL_SCALE = '0.25 0.15'
const PLAYER_SCALE = '2.5 2'
const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

// Transforming the full player's wrapper would change its containing block.
function animationTarget(el: Element): HTMLElement | null {
  const target = (el as HTMLElement).dataset.dock === 'full' ? el.firstElementChild : el
  if (!(target instanceof HTMLElement) || typeof target.animate !== 'function') return null
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null
  target.style.transformOrigin = transformOrigin.value
  return target
}

function runAnimation(el: Element, keyframes: Keyframe[], duration: number, done: () => void) {
  const target = animationTarget(el)
  if (!target) return done()
  target.animate(keyframes, { duration, easing: EASING }).finished.then(done, done)
}

function handleEnter(el: Element, done: () => void) {
  const from = (el as HTMLElement).dataset.dock === 'full' ? PILL_SCALE : '0.85'
  runAnimation(
    el,
    [
      { opacity: 0, scale: from },
      { opacity: 1, scale: '1' },
    ],
    280,
    done,
  )
}

function handleLeave(el: Element, done: () => void) {
  const to = (el as HTMLElement).dataset.dock === 'full' ? PILL_SCALE : PLAYER_SCALE
  runAnimation(
    el,
    [
      { opacity: 1, scale: '1' },
      { opacity: 0, scale: to },
    ],
    200,
    done,
  )
}
</script>

<template>
  <Teleport :to="readerLayer ?? 'body'" :disabled="!readerLayer">
    <Transition :css="false" @enter="handleEnter" @leave="handleLeave">
      <div v-if="surface === 'full'" key="full" ref="expandedRoot" data-dock="full">
        <MediaOverlayFullPlayer @minimise="minimise" />
      </div>
      <div
        v-else-if="surface === 'pill'"
        key="pill"
        data-dock="pill"
        class="z-50 flex flex-col items-center gap-1.5 transition-[bottom] duration-300"
        :class="[readerLayer ? 'absolute' : 'fixed', anchorClass, positionClass]"
        :style="dragStyle"
      >
        <div class="flex items-center gap-2">
          <MediaOverlayDetachedChips side="back" />
          <div
            class="flex items-center gap-1 rounded-full border p-1.5 shadow-2xl"
            :class="[
              isOutsideReader ? 'border-primary/50 bg-popover/95 ring-4 ring-primary/15 backdrop-blur-md' : 'border-border bg-card',
              frameCursorClass,
            ]"
            @pointerdown="handlePointerDown"
            @click.capture="handleClickCapture"
          >
            <button
              v-if="isBackground"
              ref="openButton"
              type="button"
              data-test="background-now-playing"
              class="flex min-w-0 items-center gap-2.5 rounded-full py-0.5 pr-2 pl-0.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
              :aria-label="t('reader.narration.openControls')"
              @click="expand"
            >
              <span class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                <CoverFill v-if="currentBook?.coverUrl" :src="currentBook.coverUrl" />
                <Headphones v-else class="h-4 w-4 text-muted-foreground" />
              </span>
              <span class="flex min-w-0 max-w-[min(14rem,calc(100vw-10rem))] flex-col leading-tight">
                <span class="truncate text-sm font-semibold text-foreground">{{ currentBook?.title ?? t('reader.narration.fallbackTitle') }}</span>
                <span v-if="currentBook?.author" class="truncate text-xs text-muted-foreground">{{ currentBook.author }}</span>
              </span>
              <AudioLines class="h-4 w-4 shrink-0 text-primary" :class="{ 'animate-pulse': isPlaying }" />
            </button>
            <button
              type="button"
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
              :aria-label="toggleLabel"
              :title="toggleLabel"
              @click="toggle"
            >
              <LoaderCircle v-if="isWaitingForAudio" class="h-4 w-4 animate-spin" />
              <Pause v-else-if="isPlaying" class="h-4 w-4" />
              <Play v-else class="h-4 w-4" />
            </button>
            <button
              v-if="!isBackground"
              ref="openButton"
              type="button"
              class="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
              :aria-label="t('reader.narration.openControls')"
              @click="expand"
            >
              <AudioLines class="h-4 w-4" :class="{ 'animate-pulse': isPlaying }" />
            </button>
            <button
              v-if="canMinimise"
              type="button"
              data-test="collapse-to-mini"
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
              :aria-label="t('reader.narration.collapseToMini')"
              :title="t('reader.narration.collapseToMini')"
              @click="handleCollapseToMini"
            >
              <ChevronDown class="h-4 w-4" />
            </button>
          </div>
          <MediaOverlayDetachedChips side="from-here" />
        </div>
        <div
          v-if="error"
          role="alert"
          class="max-w-[min(320px,calc(100vw-16px))] truncate rounded-full border border-destructive/40 bg-card px-3 py-1 text-xs font-medium text-destructive shadow-lg"
        >
          {{ error }}
        </div>
      </div>
      <div
        v-else-if="surface === 'mini'"
        key="mini"
        data-dock="mini"
        class="fixed z-50 right-4 transition-[bottom] duration-300"
        :class="positionClass"
      >
        <button
          type="button"
          data-test="mini-expand"
          class="flex h-12 w-12 items-center justify-center overflow-hidden rounded-full bg-muted shadow-2xl ring-2 ring-primary focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/55"
          :aria-label="t('reader.narration.expandFromMini')"
          :title="t('reader.narration.expandFromMini')"
          @click="handleExpandFromMini"
        >
          <CoverFill v-if="currentBook?.coverUrl" :src="currentBook.coverUrl" />
          <Headphones v-else class="h-5 w-5 text-muted-foreground" />
        </button>
        <button
          type="button"
          data-test="mini-toggle"
          class="absolute -right-1.5 -bottom-1.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
          :aria-label="toggleLabel"
          :title="toggleLabel"
          @click="toggle"
        >
          <LoaderCircle v-if="isWaitingForAudio" class="h-3.5 w-3.5 animate-spin" />
          <Pause v-else-if="isPlaying" class="h-3.5 w-3.5" />
          <Play v-else class="h-3.5 w-3.5" />
        </button>
      </div>
    </Transition>
  </Teleport>
</template>
