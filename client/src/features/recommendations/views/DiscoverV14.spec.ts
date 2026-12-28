import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { Permission, type DiscoverLatestCard, type DiscoverLatestGroup } from '@bookorbit/types'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { absent, browseAnswer, pick, response, shelf } from '../__tests__/fixtures'
import DiscoverView from './DiscoverView.vue'
import DiscoverHeaderView from './DiscoverHeaderView.vue'

const api = vi.hoisted(() => vi.fn<(path: string, init?: RequestInit) => Promise<Response>>())
const user = shallowRef<{ id: number; permissions: string[] } | null>(null)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))

const prefix = '/api/v1/recommendations'
const owned = pick('Owned', { ebook: { ...absent, ownedBookId: 2 } })
const winner = pick('Winner', { reason: { kind: 'award', result: 'winner' } })
const nominee = pick('Nominee', { reason: { kind: 'award', result: 'nominee' } })
const match = pick('Match', { matchSeed: 'Dune' })
const webBooks = [match, owned, ...Array.from({ length: 6 }, (_, index) => pick(`Article work ${index}`))]
const pickFromList = { item: match, cardId: 'list:web' }
const sources = { web: 'web', critics: 'npr', readers: 'hardcover', clubs: 'book_clubs', awards: 'award' } as const
const titles = { web: 'Article', critics: 'Critic picks', readers: 'Reader picks', clubs: 'Club picks', awards: 'Hugo Award 2026' } as const

function card(group: DiscoverLatestGroup, books = [pick(group), owned]): DiscoverLatestCard {
  return {
    id: group === 'awards' ? 'award:hugo:2026' : `list:${group}`,
    kind: 'list',
    group,
    source: sources[group],
    sourceName: group === 'web' ? 'Example magazine' : titles[group],
    title: titles[group],
    dated: 'published',
    datedAt: new Date().toISOString(),
    covers: [],
    books,
    total: books.length,
    matched: group === 'web' ? 1 : 0,
    inLibrary: books.includes(owned) ? 1 : 0,
    ...(group === 'awards' ? { awardId: 'hugo' as const } : {}),
  }
}

const web = card('web', webBooks)
const readers = card('readers', [pick('Reader 1'), pick('Reader 2')])
const feed = {
  cards: [web, card('clubs'), card('critics'), readers, card('awards', [nominee, winner])],
  opened: [],
  pick: pickFromList,
  personal: 'ready',
  restricted: false,
}
const { viewMode } = useDisplaySettings()
let wrapper: VueWrapper
let destroyHistory: () => void

beforeEach(() => {
  user.value = { id: 11, permissions: [Permission.BookRequestAccess, Permission.ManageMetadataConfig] }
  window.history.replaceState(null, '', '/')
  viewMode.value = 'grid'
  const browse = browseAnswer(response([shelf('personal', [pick('Personal work')]), shelf('genre', [pick('Genre work')], 'genre')]))
  browse.headers = [
    {
      id: 'award:hugo',
      title: 'Hugo Award 2026',
      source: 'awards',
      kind: 'award',
      year: 2026,
      awardId: 'hugo',
      about: 'Voted on by Worldcon members.',
      total: 2,
      items: [nominee, winner],
    },
  ]
  api.mockReset().mockImplementation(async (path) => {
    if (path.startsWith(`${prefix}/browse?`)) return Response.json(browse)
    if (path === `${prefix}/latest?books=1`) return Response.json(feed)
    if (path.includes('/latest/cards/') && path.endsWith('/opened')) return new Response(null, { status: 204 })
    if (path === `${prefix}/latest/cards/list%3Aweb?page=1`)
      return Response.json({ card: web, best: [match], rest: webBooks.slice(1), page: 1, pageCount: 1 })
    if (path === `${prefix}/saved?books=1&page=1`)
      return Response.json({ books: [{ ...pick('Saved work'), saved: true }], lists: [{ ...web, saved: true }], page: 1, pageCount: 1 })
    if (path === `${prefix}/awards`)
      return Response.json({ awards: [{ id: 'hugo', title: 'Hugo', category: null, years: [{ year: 2026, winners: 1, nominees: 1 }] }] })
    if (path === '/api/v1/libraries')
      return Response.json([
        { id: 1, name: 'Print' },
        { id: 2, name: 'Audio' },
      ])
    return Response.json({})
  })
})

afterEach(() => {
  wrapper?.unmount()
  destroyHistory?.()
  user.value = null
  viewMode.value = 'grid'
})

async function render(path = '/discover', template = '<RouterView />') {
  const history = createWebHistory()
  destroyHistory = history.destroy
  const router = createRouter({
    history,
    routes: [
      { name: 'recommendations', path: '/discover', component: DiscoverView },
      { name: 'recommendations-header', path: '/discover/list/:id', component: DiscoverHeaderView },
      { name: 'recommendations-award', path: '/discover/awards/:awardId', component: { template: '<div />' } },
      { name: 'book-detail', path: '/books/:bookId', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  wrapper = mount(
    { template },
    {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { BookCoverPlaceholder: true, DiscoverPanel: true, PageTitleRow: { props: ['title'], template: '<h1>{{ title }}</h1>' } },
      },
    },
  )
  await flushPromises()
  return router
}

function shelves() {
  return wrapper.findAll('[data-discover-shelf]').map((row) => row.attributes('data-discover-shelf'))
}

async function select(label: string) {
  const control = wrapper.findAll('button').find((button) => button.text() === label || button.attributes('aria-label') === label)
  expect(control).toBeDefined()
  await control!.trigger('click')
  await flushPromises()
}

describe('Discover v14', () => {
  it('interleaves the personal rows and organic lists and keeps the same shell when changing tabs', async () => {
    const router = await render()
    const shell = wrapper.get('[data-discover-shell]').element
    const bar = shell.lastElementChild
    expect(shelves()).toEqual(['personal', 'list:web', 'genre', 'list:clubs', 'list:critics', 'list:readers', 'award:hugo:2026'])
    // A list keeps the books the reader owns; only rows made for the reader leave them out.
    expect(wrapper.find('[data-discover-work="Owned"]').exists()).toBe(true)
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search books or authors')

    await router.push({ query: { view: 'lists' } })
    await flushPromises()
    expect(wrapper.get('[data-discover-shell]').element).toBe(shell)
    expect(shell.lastElementChild).toBe(bar)
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search lists, books or authors')
    expect(wrapper.findAll('[data-discover-group]').map((group) => group.attributes('data-discover-group'))).toEqual([
      'web',
      'readers',
      'critics',
      'clubs',
      '2026',
    ])
    expect(wrapper.find('[data-discover-work="Owned"]').exists()).toBe(true)
    expect(wrapper.text()).toContain("Today's pick from the lists")
    expect(wrapper.text()).toContain('From Article')
    expect(wrapper.text()).not.toContain('0 match')

    await select('Awards')
    expect(wrapper.get('[data-discover-group]').attributes('data-discover-group')).toBe('2026')
    expect(api.mock.calls.some(([path]) => path.includes('byYear=1&group=awards'))).toBe(true)
    expect(wrapper.findAll('[data-discover-group="2026"] [data-discover-shelf]')).toHaveLength(1)
    expect(wrapper.findAll('[data-discover-group="2026"] [data-discover-work]').map((node) => node.attributes('data-discover-work'))).toEqual([
      'Winner',
      'Nominee',
    ])
    expect(wrapper.text()).toContain('Voted on by Worldcon members.')
    expect(wrapper.text()).toContain('All awards')
    await select('Hugo')
    expect(router.currentRoute.value.query.award).toBe('hugo')
    expect(api.mock.calls.some(([path]) => path.includes('group=awards&award=hugo'))).toBe(true)

    await select('Saved')
    expect(wrapper.get('[data-discover-shell]').element).toBe(shell)
    expect(shell.lastElementChild).toBe(bar)
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search saved books and lists')
    expect(shelves()).toEqual(['saved', 'list:web'])
    await select('Books')
    expect(shelves()).toEqual(['saved'])
    await router.replace({ query: { view: 'saved', filter: 'lists' } })
    await flushPromises()
    expect(shelves()).toEqual(['list:web'])
  })

  it.each(['link', 'browser'])('restores the feed scroll position on %s Back', async (method) => {
    viewMode.value = 'list'
    const router = await render('/discover?view=lists&group=web')
    viewMode.value = 'list'
    await flushPromises()
    const getScroller = () => wrapper.get('[data-discover-scroll]').element
    getScroller().scrollTop = 412
    expect(wrapper.findAll('[data-discover-work]')).toHaveLength(6)
    await wrapper.get('[data-discover-show-all]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('recommendations-header'))
    await flushPromises()
    expect(wrapper.get('input').attributes('placeholder')).toBe('Search this list')
    expect(wrapper.get('[data-discover-list-back]').text()).toContain('Back to Lists and awards')
    expect(wrapper.findAll('[data-discover-work]')).toHaveLength(8)
    if (method === 'link') await wrapper.get('[data-discover-list-back]').trigger('click')
    else router.back()
    await vi.waitFor(() => expect(getScroller().scrollTop).toBe(412))
    expect(router.currentRoute.value.query.group).toBe('web')
  })
  it('searches beyond the displayed page using the existing card endpoint', async () => {
    const original = api.getMockImplementation()!
    const end = `${prefix}/latest/cards/list%3Aweb`
    api.mockImplementation((path, init) => {
      if (path === `${end}?page=1`) return Promise.resolve(Response.json({ card: web, best: [match], rest: [], page: 1, pageCount: 2 }))
      if (path === `${end}?page=2`)
        return Promise.resolve(Response.json({ card: web, best: [], rest: [pick('Second shelf')], page: 2, pageCount: 2 }))
      return original(path, init)
    })
    await render('/discover/list/latest%3Alist%3Aweb?view=lists')
    await wrapper.get('input[type="search"]').setValue('Second')
    await vi.waitFor(() => expect(wrapper.find('[data-discover-work="Second shelf"]').exists()).toBe(true))
    expect(wrapper.find('[data-discover-work="Match"]').exists()).toBe(false)
    expect(api).toHaveBeenCalledWith(`${end}?page=2`, { signal: expect.any(AbortSignal) })
  })
  it('waits for the catalogue and retries a catalogue failure without replaying Latest on page two', async () => {
    const original = api.getMockImplementation()!
    let fail = true
    api.mockImplementation(async (path, init) => {
      if (!path.startsWith(`${prefix}/browse?`)) return original(path, init)
      if (fail) return new Response(null, { status: 500 })
      const body = browseAnswer(response(), 2)
      body.headers = [{ id: 'npr:2024:sff', source: 'npr', kind: 'list', title: 'Older critics', total: 1, year: 2024, items: [pick('Older book')] }]
      return Response.json(body)
    })
    const router = await render('/discover?view=lists&page=2&group=critics')
    expect(shelves()).toEqual([])
    expect(wrapper.text()).toContain('Retry')
    fail = false
    await select('Retry')
    expect(shelves()).toEqual(['npr:2024:sff'])
    expect(wrapper.text()).not.toContain("Today's pick from the lists")
    await wrapper.get('input[type="search"]').setValue('unseen book')
    await vi.waitFor(() => expect(api.mock.calls.some(([path]) => path.includes('q=unseen+book'))).toBe(true))
    expect(router.currentRoute.value.query.q).toBe('unseen book')
  })

  it('says a filter did not load rather than showing the rows of the last one', async () => {
    const original = api.getMockImplementation()!
    let fail = false
    api.mockImplementation(async (path, init) => {
      if (!path.startsWith(`${prefix}/browse?`)) return original(path, init)
      if (fail) return new Response(null, { status: 500 })
      const body = browseAnswer(response())
      body.headers = [
        { id: 'hardcover:trending', source: 'hardcover', kind: 'list', title: 'Older readers', total: 1, year: null, items: [pick('Older book')] },
      ]
      return Response.json(body)
    })
    await render('/discover?view=lists&group=readers')
    expect(shelves()).toContain('hardcover:trending')
    fail = true
    await select('Awards')
    expect(shelves()).toEqual([])
    expect(wrapper.text()).toContain('Retry')
  })

  it.each([
    ['npr:2025:sff', 2025],
    ['hardcover:trending', null],
  ])('shows a search hit from %s that the copy in the feed does not carry', async (id, year) => {
    const original = api.getMockImplementation()!
    const source = year ? 'npr' : 'hardcover'
    const copy = { ...card(year ? 'critics' : 'readers', [pick('Deep title elsewhere'), pick('In the feed')]), id: `list:${id}` }
    api.mockImplementation(async (path, init) => {
      if (path === `${prefix}/latest?books=1`) return Response.json({ ...feed, cards: [copy] })
      if (!path.startsWith(`${prefix}/browse?`)) return original(path, init)
      const body = browseAnswer(response())
      const books = path.includes('q=deep') ? [pick('Deep title elsewhere'), pick('Deep in the list')] : [pick('In the feed')]
      body.headers = [{ id, source, kind: 'list', title: 'Long list', total: books.length, year, items: books }]
      return Response.json(body)
    })
    await render('/discover?view=lists')
    expect(shelves()).toEqual([`list:${id}`])
    await wrapper.get('input[type="search"]').setValue('deep')
    await vi.waitFor(() => expect(wrapper.find('[data-discover-work="Deep in the list"]').exists()).toBe(true))
    expect(shelves()).toEqual([id])
  })

  it('renders full personal shelves and restores Highly recommended', async () => {
    const original = api.getMockImplementation()!
    api.mockImplementation(async (path, init) => {
      if (!path.startsWith(`${prefix}/browse?`)) return original(path, init)
      const url = new URL(path, window.location.origin)
      const size = url.searchParams.has('fullPersonal') ? 20 : 8
      const body = browseAnswer(
        response([
          shelf(
            'personal',
            Array.from({ length: size }, (_, index) => pick(`Personal ${index}`)),
          ),
        ]),
      )
      body.pinned.push({
        id: 'highly_recommended',
        source: 'top_picks',
        kind: 'highly_recommended',
        title: 'Highly recommended',
        total: 1,
        year: null,
        items: [pick('Popular')],
      })
      return Response.json(body)
    })
    await render()
    expect(wrapper.get('[data-discover-shelf="personal"]').findAll('[data-discover-work]')).toHaveLength(20)
    expect(shelves()).toContain('highly_recommended')
  })

  it('uses metadata-only saves in Lists and lets old saved personal lists be unsaved in both places', async () => {
    const original = api.getMockImplementation()!
    const made = { ...web, id: 'made:more_like:dune', kind: 'made', source: 'made_for_you', saved: true, matched: webBooks.length }
    api.mockImplementation(async (path, init) => {
      if (path === `${prefix}/saved?books=1&page=1`) return Response.json({ books: [], lists: [made], page: 1, pageCount: 1 })
      if (path === `${prefix}/latest/cards/made%3Amore_like%3Adune?page=1`)
        return Response.json({ card: made, best: webBooks, rest: [], page: 1, pageCount: 1 })
      return original(path, init)
    })
    const router = await render('/discover?view=lists')
    expect(api).toHaveBeenCalledWith(`${prefix}/saved?page=1`)
    await select('Saved')
    await vi.waitFor(() => expect(wrapper.find('[aria-label="Unsave Article"]').exists()).toBe(true))
    expect(wrapper.text()).not.toContain('shown first')
    await router.push('/discover/list/latest%3Amade%3Amore_like%3Adune?view=saved')
    await vi.waitFor(() => expect(wrapper.find('[aria-label="Unsave Article"]').exists()).toBe(true))
  })

  it('closes the book sheet when the reader leaves, as the kept-alive page would leave it on top of the next one', async () => {
    const router = await render('/discover', '<RouterView v-slot="{ Component }"><KeepAlive><component :is="Component" /></KeepAlive></RouterView>')
    await wrapper.get('[data-discover-work="Owned"]').trigger('click')
    const panel = wrapper.findComponent({ name: 'DiscoverPanel' })
    expect(panel.props('detail')).toMatchObject({ workKey: 'Owned' })
    await router.push('/books/2')
    await flushPromises()
    expect(panel.props('detail')).toBeNull()
  })

  it('shows a new build whole on return, and refreshes the lists with it', async () => {
    const original = api.getMockImplementation()!
    const build = (title: string, generatedAt: string) => browseAnswer({ ...response([shelf('personal', [pick(title)])]), generatedAt })
    let answer = build('Old pick', '2026-12-26T00:00:00Z')
    api.mockImplementation((path, init) => (path.startsWith(`${prefix}/browse?`) ? Promise.resolve(Response.json(answer)) : original(path, init)))
    const router = await render('/discover', '<RouterView v-slot="{ Component }"><KeepAlive><component :is="Component" /></KeepAlive></RouterView>')
    expect(wrapper.find('[data-discover-work="Old pick"]').exists()).toBe(true)
    const latest = () => api.mock.calls.filter(([path]) => path === `${prefix}/latest?books=1`).length
    expect(latest()).toBe(1)

    await router.push('/books/2')
    await router.push('/discover')
    await flushPromises()
    expect(latest()).toBe(1)

    answer = build('New pick', '2026-12-27T00:00:00Z')
    await router.push('/books/2')
    await router.push('/discover')
    await flushPromises()
    expect(wrapper.find('[data-discover-work="New pick"]').exists()).toBe(true)
    expect(wrapper.find('[data-discover-work="Old pick"]').exists()).toBe(false)
    expect(latest()).toBe(2)
  })

  it('offers Request all on a full list and shows progress during the batch', async () => {
    const original = api.getMockImplementation()!
    let finish!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    api.mockImplementation((path, init) => (path === '/api/v1/book-requests/pairs' ? pending.then((res) => res.clone()) : original(path, init)))
    await render('/discover/list/latest%3Alist%3Aweb?view=lists')
    const requests = () => api.mock.calls.filter(([path]) => path === '/api/v1/book-requests/pairs')
    const answerDialog = async (label: string) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        ({ textContent }) => textContent?.trim() === label,
      )
      expect(button).toBeDefined()
      button!.click()
      await flushPromises()
    }
    await select('Request all')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Request 7 books?')
    await answerDialog('Cancel')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(requests()).toHaveLength(0)

    await select('Request all')
    await answerDialog('Request')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Requesting 1 of 7'))
    finish(Response.json({ ebook: { request: { id: 12, status: 'pending' } }, audiobook: { request: { id: 13, status: 'pending' } } }))
    await vi.waitFor(() => expect(wrapper.text()).not.toContain('Requesting'))
  })
})
