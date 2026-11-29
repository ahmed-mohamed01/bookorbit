<script setup lang="ts">
import { Play } from '@lucide/vue'
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { NARRATION_ABOVE_FOOTER_CLASS } from '../composables/useNarrationDockPosition'
import { registerNarrationReaderLayer } from '../composables/useNarrationReaderLayer'

// Fork: `viaIndex` when the narration is the audiobook, read along from the book's timing index.
defineProps<{ visible: boolean; viaIndex?: boolean }>()
const emit = defineEmits<{ start: [] }>()

const { t } = useI18n()
const layer = useTemplateRef<HTMLElement>('layer')
let unregister: (() => void) | undefined

onMounted(() => {
  if (layer.value) unregister = registerNarrationReaderLayer(layer.value)
})

onBeforeUnmount(() => unregister?.())

function handleStart() {
  emit('start')
}
</script>

<template>
  <div ref="layer" class="absolute inset-x-0 bottom-0 z-50 h-0">
    <Transition name="start-pill">
      <button
        v-if="visible"
        type="button"
        class="absolute left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        :class="NARRATION_ABOVE_FOOTER_CLASS"
        @click="handleStart"
      >
        <Play class="h-3.5 w-3.5" />
        {{ viaIndex ? t('reader.header.listenViaTimingIndex') : t('reader.header.listenWithNarration') }}
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.start-pill-enter-active,
.start-pill-leave-active {
  transition:
    opacity 0.3s ease,
    translate 0.3s ease;
}
.start-pill-enter-from,
.start-pill-leave-to {
  opacity: 0;
  translate: -50% 1rem;
}
</style>
