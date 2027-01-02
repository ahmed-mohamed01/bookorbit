import { ref, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'

/**
 * Whether this reader was opened to peek, which leaves the saved place alone. It follows the address
 * only while that is still this reader's own: a voice outlives its reader, and the next page's address
 * would otherwise turn a peek into reading just before the reader closes.
 */
export function useReaderPeekMode(bookId: number, fileId: number): Readonly<Ref<boolean>> {
  const route = useRoute()
  const isPeek = ref(readMode())

  function readMode(): boolean {
    const mode = route.query.mode
    return (Array.isArray(mode) ? mode[0] : mode) === 'peek'
  }

  watch(
    () => (Number(route.params.bookId) === bookId && Number(route.params.fileId) === fileId ? readMode() : isPeek.value),
    (peek) => {
      isPeek.value = peek
    },
    { flush: 'sync' },
  )

  return isPeek
}
