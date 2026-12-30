import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { ForkStoryGuidePeekPlace } from '@bookorbit/types'
import { fetchStoryGuidePeek } from '../api/story-guide-peek.api'
import { clearStoryGuidePeekCache, provideStoryGuidePeek } from '../composables/useStoryGuidePeek'
import type { FactInfo } from '../lib/story-guide-series'
import { end, quote } from '../lib/story-guide.test-fixture'
import StoryGuideFactInfo from './StoryGuideFactInfo.vue'

vi.mock('../api/story-guide-peek.api', () => ({ fetchStoryGuidePeek: vi.fn<typeof fetchStoryGuidePeek>() }))
const fetchPeek = vi.mocked(fetchStoryGuidePeek)

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { render: () => null } },
    { path: '/read/:bookId/:fileId', name: 'reader', component: { render: () => null } },
  ],
})

const info: FactInfo = {
  fact: 'Rope scar on left palm',
  cause: {
    text: 'The gate fell.',
    where: { label: 'Book 1, chapter 3', origin: { book: 1, chapter: 'ch. 3', at: end(2), open: quote(2, 'The gate fell.', 40) } },
  },
  first: { label: 'Book 2, chapter 1', origin: { book: 2, chapter: 'ch. 1', at: end(0) } },
  again: [{ label: 'Book 1, chapter 9', origin: { book: 1, chapter: 'ch. 9', at: end(8) } }, { label: 'and 2 more' }],
}

let wrapper: VueWrapper | undefined

function mountInfo(context: { bookId: number; fileId: number; position?: number } | null, details = info) {
  const Host = defineComponent({
    setup() {
      provideStoryGuidePeek(() => context)
      return () => h(StoryGuideFactInfo, { info: details })
    },
  })
  wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } })
}

async function toggleBox() {
  document.querySelector<HTMLButtonElement>('[data-testid=story-guide-fact-info]')!.click()
  await flushPromises()
  return document.querySelector('[data-testid=story-guide-fact-info-box]')
}

async function openBox() {
  const box = await toggleBox()
  expect(box).not.toBeNull()
  return box!
}

async function reopenBox() {
  expect(await toggleBox()).toBeNull()
  return openBox()
}

const links = (box: Element) => [...box.querySelectorAll<HTMLAnchorElement>('[data-testid=story-guide-fact-place-link]')]

beforeEach(() => {
  clearStoryGuidePeekCache()
  fetchPeek.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('StoryGuideFactInfo peek links', () => {
  it('links the places the server can open and leaves the rest as text', async () => {
    fetchPeek.mockImplementation(async (_file, places: ForkStoryGuidePeekPlace[]) =>
      places.map((place) =>
        place.book === 1 && place.s === 2
          ? { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/6!/4/2/1:0)', precision: 'exact' as const }
          : null,
      ),
    )
    mountInfo({ bookId: 431, fileId: 12, position: 2 })
    const box = await openBox()

    expect(fetchPeek).toHaveBeenCalledExactlyOnceWith(12, [{ book: 1, s: 2, o: 40, q: 'The gate fell.' }, { s: 0 }, { book: 1, s: 8 }])
    const [link] = links(box)
    expect(links(box)).toHaveLength(1)
    expect(link!.textContent!.trim()).toBe('Book 1, chapter 3')
    expect(link!.getAttribute('aria-label')).toBe('Peek at Book 1, chapter 3 in the reader')
    const href = new URL(link!.getAttribute('href')!, 'http://x')
    expect(href.pathname).toBe('/read/430/21')
    expect(Object.fromEntries(href.searchParams)).toEqual({
      format: 'epub',
      mode: 'peek',
      cfi: 'epubcfi(/6/6!/4/2/1:0)',
      from: 'story-guide',
      guide: '431',
      place: 'Book 1, chapter 3',
      precision: 'exact',
    })
    expect(box.textContent).toContain('Book 2, chapter 1')
    expect(box.textContent).toContain('and 2 more')
  })

  it('lists each piece of evidence and links a current-book chapter without a series position', async () => {
    fetchPeek.mockResolvedValue([{ bookId: 431, fileId: 12, format: 'epub', cfi: 'epubcfi(/6/6!/4/2/1:0)', precision: 'chapter' }, null])
    mountInfo(
      { bookId: 431, fileId: 12, position: 2 },
      {
        fact: 'Isti repairs locks.',
        evidence: [
          { text: 'Isti replaced the tumblers.', where: { label: 'The Flood', through: end(2) } },
          { text: 'Isti recut the keys.', where: { label: 'Book 1, The Crossing', origin: { book: 1, chapter: 'The Crossing', at: end(1) } } },
        ],
      },
    )
    expect(document.querySelector('[data-testid=story-guide-fact-info]')!.getAttribute('aria-label')).toBe(
      'Where this comes from: Isti repairs locks.',
    )
    const box = await openBox()
    expect([...box.querySelectorAll('p')].map((paragraph) => paragraph.textContent?.trim())).toEqual([
      'Isti replaced the tumblers.',
      'The Flood',
      'Isti recut the keys.',
      'Book 1, The Crossing',
    ])
    expect(fetchPeek).toHaveBeenCalledExactlyOnceWith(12, [{ s: 2 }, { book: 1, s: 1 }])
    expect(links(box).map((link) => link.textContent?.trim())).toEqual(['The Flood'])
  })

  it('asks once per found place across openings', async () => {
    const found = { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/6!/4/2/1:0)', precision: 'chapter' as const }
    fetchPeek.mockResolvedValue([found, found, found])
    mountInfo({ bookId: 431, fileId: 12, position: 2 })
    await openBox()
    expect(links(await reopenBox())).toHaveLength(3)
    expect(fetchPeek).toHaveBeenCalledOnce()
  })

  it('asks again on the next opening for a place that had no target', async () => {
    const found = { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/6!/4/2/1:0)', precision: 'chapter' as const }
    fetchPeek.mockResolvedValueOnce([found, null, null]).mockResolvedValueOnce([found, null])
    mountInfo({ bookId: 431, fileId: 12, position: 2 })
    await openBox()
    expect(links(await reopenBox())).toHaveLength(2)
    expect(fetchPeek).toHaveBeenCalledTimes(2)
    expect(fetchPeek.mock.calls[1]).toEqual([12, [{ s: 0 }, { book: 1, s: 8 }]])
  })

  it('names the fact on its button', async () => {
    mountInfo(null)
    expect(document.querySelector('[data-testid=story-guide-fact-info]')!.getAttribute('aria-label')).toBe(
      'Where this comes from: Rope scar on left palm',
    )
  })

  it('asks again after a failed read and shows plain text meanwhile', async () => {
    fetchPeek.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([null, null, null])
    mountInfo({ bookId: 431, fileId: 12, position: 2 })
    expect(links(await openBox())).toHaveLength(0)
    await reopenBox()
    expect(fetchPeek).toHaveBeenCalledTimes(2)
  })

  it('shows plain text without a guide file', async () => {
    mountInfo(null)
    expect(links(await openBox())).toHaveLength(0)
    expect(fetchPeek).not.toHaveBeenCalled()
  })
})
