import { onScopeDispose, ref, shallowRef } from 'vue'

const openReaders = ref(0)
const openFileId = ref<number | null>(null)
const readerLayer = shallowRef<HTMLElement | null>(null)

// Called from the reader's setup, whatever format it shows. The pill only exists on reader pages: the
// app shell has its own bar, and the moment between the two pages has none.
export function registerNarrationReader(fileId: number | null = null) {
  openReaders.value++
  openFileId.value = fileId
  onScopeDispose(() => {
    openReaders.value--
    if (openFileId.value === fileId) openFileId.value = null
  })
}

// The ebook reader's content frame, which the narration controls are centred in. Other readers have none.
export function registerNarrationReaderLayer(element: HTMLElement): () => void {
  readerLayer.value = element
  return () => {
    if (readerLayer.value === element) readerLayer.value = null
  }
}

export function useNarrationReaderLayer() {
  return { openReaders, openFileId, readerLayer }
}
