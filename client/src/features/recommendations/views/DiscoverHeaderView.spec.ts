import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { DiscoverHeaderPage, DiscoverItem } from '@bookorbit/types'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { forkLibraryRoutes } from '@/router/fork-routes'
import { browseAnswer, pick, response } from '../__tests__/fixtures'
import DiscoverCard from '../components/DiscoverCard.vue'
import DiscoverIndexRow from '../components/DiscoverIndexRow.vue'
import DiscoverPager from '../components/DiscoverPager.vue'
import DiscoverPanel from '../components/DiscoverPanel.vue'
import DiscoverHeaderView from './DiscoverHeaderView.vue'

/** Promise.withResolvers, which the test tsconfig's lib does not include yet. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const api = vi.hoisted(() => vi.fn<(path: string) => Promise<Response>>())
const account = { id: 1, permissions: [] }
const user = shallowRef<typeof account | null>(account)
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<(message: string) => void>() } }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  api: (url: string) =>
    url.startsWith('/api/v1/recommendations/browse/headers/')
      ? api(url)
      : Promise.resolve(
          Response.json(url === '/api/v1/libraries' ? [] : url.includes('/browse?') ? browseAnswer(response()) : { lists: [], awards: [] }),
        ),
}))

const id = 'npr:2025:sff'
const path = '/discover/list/npr%3A2025%3Asff'
const endpoint = '/api/v1/recommendations/browse/headers/npr%3A2025%3Asff'
const title = 'NPR Science Fiction & Fantasy 2025'
const books = Array.from({ length: 38 }, (_, index) => pick(`Book ${index + 1}`))
const { viewMode } = useDisplaySettings()
let wrapper: VueWrapper | undefined
let previousMode = viewMode.value

function answer(items: DiscoverItem[], page = 1, pageCount = 1, total = items.length, kind: DiscoverHeaderPage['header']['kind'] = 'list') {
  return Response.json({
    header: { id, title, items, kind, source: kind === 'highly_recommended' ? 'top_picks' : 'npr', year: 2025, total },
    page,
    pageCount,
  } satisfies DiscoverHeaderPage)
}

async function render(url = path) {
  const routes = forkLibraryRoutes.filter(({ path }) => path === '/discover/list/:id')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/discover', name: 'recommendations', component: { template: '<div />' } },
      { path: '/discover/awards/:awardId', name: 'recommendations-award', component: { template: '<div />' } },
      ...routes,
    ],
  })
  await router.push(url)
  wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router], stubs: { DiscoverPanel: true } } })
  await flushPromises()
  return { router, view: wrapper.getComponent(DiscoverHeaderView) }
}

beforeEach(() => {
  user.value = account
  vi.mocked(toast.error).mockClear()
  api.mockReset().mockImplementation(async () => answer(books))
  previousMode = viewMode.value
  viewMode.value = 'list'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  viewMode.value = previousMode
  vi.useRealTimers()
})

describe('DiscoverHeaderView', () => {
  it('loads page one of the selected header with all 38 items and uses the saved view choice', async () => {
    const { view } = await render()
    expect(api).toHaveBeenCalledWith(`${endpoint}?page=1`)
    expect(view.get('h1').text()).toBe('Discover')
    expect(view.get('[data-discover-shelf] h2').text()).toBe(title)
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
    expect(view.find('[aria-label="Lists per page"]').exists()).toBe(false)
    expect(view.find('[data-discover-sources]').exists()).toBe(false)

    await view.get('[data-discover-work="Book 1"]').trigger('click')
    expect(view.getComponent(DiscoverPanel).props('detail')).toEqual(books[0])

    viewMode.value = 'grid'
    await flushPromises()
    expect(view.findAllComponents(DiscoverCard)).toHaveLength(38)
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('says in full where the books come from under the title, with More for an award', async () => {
    const { view } = await render()
    expect(view.find('[data-discover-about]').exists()).toBe(false)

    wrapper?.unmount()
    const summary = 'Chosen by working science fiction and fantasy writers.'
    api.mockResolvedValueOnce(
      Response.json({
        header: {
          id,
          title: 'Nebula Award 2025',
          items: books,
          kind: 'award',
          source: 'awards',
          awardId: 'nebula',
          about: summary,
          year: 2025,
          total: 38,
        },
        page: 1,
        pageCount: 1,
      } satisfies DiscoverHeaderPage),
    )
    const award = (await render()).view.get('[data-discover-about]')
    expect(award.get('[data-discover-about-text]').text()).toBe(summary)
    expect(award.get('a').attributes('href')).toBe('/discover/awards/nebula-award?year=2025')
    expect(award.get('a').attributes('aria-label')).toBe('More about Nebula Award 2025')
  })

  it('searches on the server, resets the page, and keeps the old rows until the search completes', async () => {
    api.mockResolvedValueOnce(answer(books, 2, 2, 88))
    const { router, view } = await render(`${path}?page=2`)
    const pending = deferred<Response>()
    api.mockReturnValueOnce(pending.promise)

    vi.useFakeTimers()
    await view.get('input[type="search"]').setValue('Le Guin')
    await vi.advanceTimersByTimeAsync(300)
    expect(api).toHaveBeenLastCalledWith(`${endpoint}?page=1&q=Le+Guin`)
    expect(router.currentRoute.value.query).toEqual({ q: 'Le Guin' })
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)

    pending.resolve(answer([pick('Server match')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(1)
    expect(view.text()).toContain('Server match')
  })

  it('keeps the current rows during paging and uses the clamped page without reloading it', async () => {
    api.mockResolvedValueOnce(answer(books, 1, 3, 138))
    const { router, view } = await render()
    const pending = deferred<Response>()
    api.mockReturnValueOnce(pending.promise)
    view.getComponent(DiscoverPager).vm.$emit('page', 3)
    await flushPromises()

    expect(api).toHaveBeenLastCalledWith(`${endpoint}?page=3`)
    expect(router.currentRoute.value.query.page).toBe('3')
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
    expect(view.getComponent(DiscoverPager).props('page')).toBe(1)

    pending.resolve(answer([pick('Last book')], 2, 2, 51))
    await flushPromises()
    expect(router.currentRoute.value.query.page).toBe('2')
    expect(view.getComponent(DiscoverPager).props('page')).toBe(2)
    expect(view.text()).toContain('Last book')
    expect(api).toHaveBeenCalledTimes(2)
  })

  it('shows a not-found error with a link back to Discover for an unknown header', async () => {
    api.mockResolvedValueOnce(new Response(null, { status: 404 }))
    const { view } = await render('/discover/list/unknown')
    expect(view.get('[role="alert"]').text()).toContain('Discover list not found')
    expect(view.get('[data-discover-list-back]').attributes('href')).toBe('/discover?view=lists')
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(0)
  })

  it('keeps displayed rows and shows one toast when paging fails', async () => {
    api.mockResolvedValueOnce(answer(books, 1, 2, 88))
    const { view } = await render()
    api.mockRejectedValueOnce(new Error('offline'))
    view.getComponent(DiscoverPager).vm.$emit('page', 2)
    await flushPromises()

    expect(api).toHaveBeenLastCalledWith(`${endpoint}?page=2`)
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Discover could not be loaded.')
    expect(view.findComponent(LoadErrorPanel).exists()).toBe(false)

    api.mockResolvedValueOnce(answer([pick('Next book')], 2, 2, 88))
    view.getComponent(DiscoverPager).vm.$emit('page', 2)
    await flushPromises()
    expect(view.getComponent(DiscoverPager).props('page')).toBe(2)
  })

  it('shows Retry when the first load fails', async () => {
    api.mockRejectedValueOnce(new Error('offline'))
    const { view } = await render()

    expect(toast.error).not.toHaveBeenCalled()
    const retry = view.getComponent(LoadErrorPanel).get('button')
    expect(retry.text()).toBe('Retry')
    await retry.trigger('click')
    await flushPromises()
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
    expect(view.findComponent(LoadErrorPanel).exists()).toBe(false)
  })

  it('shows Retry when refetching an empty list fails', async () => {
    api.mockResolvedValueOnce(answer([]))
    const { router, view } = await render()
    api.mockRejectedValueOnce(new Error('offline'))
    await router.push({ query: { q: 'new search' } })
    await flushPromises()

    expect(toast.error).not.toHaveBeenCalled()
    expect(view.getComponent(LoadErrorPanel).get('button').text()).toBe('Retry')
    expect(view.find('[data-discover-shelf]').exists()).toBe(false)
  })

  it('waits without showing a loading indicator when there is no session', async () => {
    user.value = null
    const { view } = await render()
    expect(api).not.toHaveBeenCalled()
    expect(view.find('[role="status"]').exists()).toBe(false)

    user.value = account
    await flushPromises()
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
  })

  it('shows the sentiment line in Highly recommended rows and cards', async () => {
    const item = pick('First', { sentiment: { readersPositive: 85, critics: null } })
    api.mockResolvedValueOnce(answer([item], 1, 1, 1, 'highly_recommended'))
    const { view } = await render()

    const row = view.getComponent(DiscoverIndexRow)
    expect(row.props('showSentiment')).toBe(true)
    expect(row.text()).toContain('85%')

    viewMode.value = 'grid'
    await flushPromises()
    const card = view.getComponent(DiscoverCard)
    expect(card.props('showSentiment')).toBe(true)
    expect(card.text()).toContain('85%')
  })

  it('only displays the newest search when responses arrive out of order', async () => {
    const { router, view } = await render()
    const previous = deferred<Response>()
    api.mockReturnValueOnce(previous.promise).mockResolvedValueOnce(answer([pick('Latest result')]))
    await router.push({ query: { q: 'first' } })
    await flushPromises()
    await router.push({ query: { q: 'second' } })
    await flushPromises()
    previous.resolve(answer([pick('Stale result')]))
    await flushPromises()

    expect(view.text()).toContain('Latest result')
    expect(view.text()).not.toContain('Stale result')
  })

  it('names an empty search and can clear it', async () => {
    api.mockResolvedValueOnce(answer([], 1, 0))
    const { router, view } = await render(`${path}?q=missing`)
    expect(view.text()).toContain('No books match “missing”.')
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(0)

    vi.useFakeTimers()
    const clear = view.findAll('button').find((button) => button.text() === 'Clear search')
    expect(clear).toBeDefined()
    await clear!.trigger('click')
    await vi.advanceTimersByTimeAsync(300)
    expect(router.currentRoute.value.query).toEqual({})
    expect(view.findAllComponents(DiscoverIndexRow)).toHaveLength(38)
  })
})
