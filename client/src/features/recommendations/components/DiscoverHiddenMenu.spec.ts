import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../composables/useDiscoverHidden', async () => {
  const { ref } = await import('vue')
  return {
    useDiscoverHidden: () => ({
      kind: ref('books'),
      books: ref({
        books: [{ workKey: 'hidden-one', title: 'Hidden one', authors: [], coverUrl: null, hiddenAt: new Date().toISOString() }],
        page: 1,
        pageCount: 1,
      }),
      mutes: ref([]),
      loading: ref(false),
      error: ref(false),
      pending: ref(false),
      open: vi.fn<() => void>(),
      close: vi.fn<() => void>(),
      load: vi.fn<() => void>(),
      setPage: vi.fn<(page: number) => void>(),
      remove: vi.fn<(book: { workKey: string }) => void>(),
    }),
  }
})

import DiscoverHiddenMenu from './DiscoverHiddenMenu.vue'

describe('DiscoverHiddenMenu cover slot', () => {
  it('keeps its hidden-book thumbnails portrait outside the rows', async () => {
    const wrapper = mount(DiscoverHiddenMenu, {
      attachTo: document.body,
      global: { stubs: { BookCoverPlaceholder: true } },
    })
    await flushPromises()
    const slot = document.querySelector('[data-discover-cover-slot]')
    expect(slot).not.toBeNull()
    expect(slot?.className).toContain('aspect-2/3')
    expect(slot?.className).not.toContain('aspect-[5/6]')
    wrapper.unmount()
  })
})
