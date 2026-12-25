<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import TtsMiniPlayer from '@/features/tts/components/TtsMiniPlayer.vue'
import MediaOverlayMiniPlayer from '@/features/reader/media-overlay/components/MediaOverlayMiniPlayer.vue'
import { useNowPlayingOwner } from '../composables/useNowPlayingOwner'
import { registerNowPlayingSlot } from '../composables/useNowPlayingSlot'
import { useNowPlayingSlotClearance } from '../composables/useNowPlayingSlotClearance'
import PlayerDock from './PlayerDock.vue'

registerNowPlayingSlot()
const { owner } = useNowPlayingOwner()
useNowPlayingSlotClearance(useTemplateRef<HTMLElement>('slot'))

const ttsShown = computed(() => owner.value === 'tts')
const readAlongShown = computed(() => owner.value === 'read-along')
const anyShown = computed(() => owner.value !== null)
</script>

<template>
  <div
    ref="slot"
    class="now-playing-slot shrink-0 ps-(--shell-content-gutter) pe-(--shell-gap)"
    :class="anyShown ? 'pt-(--shell-gap) pb-[env(safe-area-inset-bottom)] [&>.dock-leave-active]:hidden [&>.slide-up-leave-active]:hidden' : ''"
  >
    <PlayerDock />
    <TtsMiniPlayer v-if="ttsShown" docked />
    <MediaOverlayMiniPlayer v-if="readAlongShown" docked />
  </div>
</template>
