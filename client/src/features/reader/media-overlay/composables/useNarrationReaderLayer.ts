import { computed, shallowRef } from 'vue'
import { useNarrationOutsideReader } from './useNarrationOutsideReader'

const readerLayer = shallowRef<HTMLElement | null>(null)

export function registerNarrationReaderLayer(element: HTMLElement): () => void {
  readerLayer.value = element
  return () => {
    if (readerLayer.value === element) readerLayer.value = null
  }
}

export function useNarrationReaderLayer() {
  const isOutsideReader = useNarrationOutsideReader()
  return computed(() => (isOutsideReader.value ? null : readerLayer.value))
}
