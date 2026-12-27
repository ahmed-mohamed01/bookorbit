import type { DiscoverLatestCard } from '@bookorbit/types'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browseAnswer, defaultBrowseSettings, pick, response } from '../__tests__/fixtures'
import DiscoverHeaderView from '../views/DiscoverHeaderView.vue'
import DiscoverView from '../views/DiscoverView.vue'

const api = vi.hoisted(() => vi.fn<(path: string, init?: RequestInit) => Promise<Response>>())
const user = shallowRef<{ id: number; permissions: string[] } | null>(null)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))

const endpoint = '/api/v1/recommendations'
const id = 'list:web'
const listPath = `/discover/list/${encodeURIComponent(`latest:${id}`)}`
const cardPath = `${endpoint}/latest/cards/${encodeURIComponent(id)}`
const feedPath = `${endpoint}/latest?books=1`
const headerPath = `${endpoint}/browse/headers/npr%3A2025?page=1`
const books = Array.from({ length: 10 }, (_, index) => pick(`Book ${index + 1}`))
const card: DiscoverLatestCard = {
  id,
  kind: 'list',
  group: 'web',
  source: 'web',
  sourceName: 'Magazine',
  title: 'Magazine picks',
  dated: 'published',
  datedAt: '2026-12-27T00:00:00Z',
  covers: [],
  books,
  // More than the row shows, so it offers Show all.
  total: books.length + 20,
  matched: 2,
  inLibrary: 0,
}
let wrapper: VueWrapper | undefined

async function render(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/discover', name: 'recommendations', component: DiscoverView },
      { path: '/discover/list/:id', name: 'recommendations-header', component: DiscoverHeaderView },
    ],
  })
  await router.push(path)
  wrapper = mount(
    {
      template: `<RouterView v-slot="{ Component, route }">
        <KeepAlive include="DiscoverView"><component :is="Component" :key="route.path" /></KeepAlive>
      </RouterView>`,
    },
    { global: { plugins: [router], stubs: { BookCoverPlaceholder: true, DiscoverPanel: true } } },
  )
  await flushPromises()
  return { router, page: wrapper }
}

function calls(path: string) {
  return api.mock.calls.filter(([url]) => url === path)
}

function browseCalls() {
  return api.mock.calls.filter(([url]) => url.startsWith(`${endpoint}/browse?`))
}

beforeEach(() => {
  user.value = { id: 42, permissions: [] }
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  api.mockImplementation(async (path) => {
    if (path.startsWith(`${endpoint}/browse?`)) return Response.json(browseAnswer(response([], { personal: 'building' })))
    if (path === feedPath) return Response.json({ cards: [card], opened: [], personal: 'building', restricted: false })
    if (path === `${cardPath}/opened`) return new Response(null, { status: 204 })
    if (path === `${cardPath}?page=1`) return Response.json({ card, best: books.slice(0, 2), rest: books.slice(2), page: 1, pageCount: 1 })
    if (path === headerPath)
      return Response.json({
        header: { id: 'npr:2025', kind: 'list', source: 'npr', title: 'NPR picks', year: 2025, items: books, total: books.length },
        page: 1,
        pageCount: 1,
      })
    if (path === `${endpoint}/settings`) return Response.json(defaultBrowseSettings)
    if (path === `${endpoint}/awards`) return Response.json({ awards: [] })
    if (path === '/api/v1/libraries') return Response.json([])
    return Response.json({ lists: [], books: [] })
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  user.value = null
  api.mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Discover route activity', () => {
  it('uses one GET and one opened POST on Show all, with no Browse refresh or hidden feed poll', async () => {
    vi.useFakeTimers()
    const { page, router } = await render('/discover?view=lists&group=web')
    expect(browseCalls()).toHaveLength(1)
    await page.get('[data-discover-show-all]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('recommendations-header')
    await vi.advanceTimersByTimeAsync(15_100)
    expect(calls(`${cardPath}?page=1`)).toHaveLength(1)
    expect(calls(`${cardPath}/opened`)).toEqual([[`${cardPath}/opened`, { method: 'POST' }]])
    expect(browseCalls()).toHaveLength(1)
    expect(calls(feedPath)).toHaveLength(1)
  })

  it('opens a cold list link without loading or polling Browse', async () => {
    vi.useFakeTimers()
    const { page } = await render(listPath)
    expect(page.get('[data-discover-shelf] h2').text()).toBe(card.title)
    await vi.advanceTimersByTimeAsync(15_100)

    expect(calls(`${cardPath}?page=1`)).toHaveLength(1)
    expect(calls(`${cardPath}/opened`)).toHaveLength(1)
    expect(calls(feedPath)).toHaveLength(0)
    expect(browseCalls()).toHaveLength(0)
  })

  it('uses the header endpoint alone for the books on a cold catalogue-list link', async () => {
    const { page } = await render('/discover/list/npr%3A2025')

    expect(page.get('[data-discover-shelf] h2').text()).toBe('NPR picks')
    expect(calls(headerPath)).toHaveLength(1)
    expect(calls(feedPath)).toHaveLength(0)
    expect(browseCalls()).toHaveLength(0)
  })

  it('discards a pending feed search when Show all opens a list before 300 ms', async () => {
    vi.useFakeTimers()
    const { page, router } = await render('/discover?view=lists&group=web')
    const showAll = page.get('[data-discover-show-all]').attributes('href') ?? ''
    await page.get('input[type="search"]').setValue('Book')
    await router.push(showAll)
    const location = router.currentRoute.value.fullPath
    await vi.advanceTimersByTimeAsync(300)

    expect(router.currentRoute.value.fullPath).toBe(location)
    expect(browseCalls()).toHaveLength(1)
  })
})
