import type { DiscoverBrowseResponse, DiscoverBrowseSettings } from '@bookorbit/types'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDiscoverBrowse } from './useDiscoverBrowse'
import { fetchDiscoverHeader, fetchDiscoverSettings } from '../api/discover'

const api = vi.hoisted(() => vi.fn<(path: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api }))

const endpoint = '/api/v1/recommendations'
const settingsPath = `${endpoint}/settings`
const browsePath = `${endpoint}/browse`
const defaults: DiscoverBrowseSettings = { sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null }

function browseResponse(page: number, settings = defaults): DiscoverBrowseResponse {
  return {
    generatedAt: null,
    personal: 'ready',
    restricted: false,
    page,
    pageCount: 5,
    headerCount: 90,
    pinned: [],
    headers: [],
    settings,
    offered: { sources: ['for_you', 'npr', 'awards'], awards: ['hugo'] },
  }
}

function pendingResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let wrapper: VueWrapper | undefined

async function openBrowse(path = '/discover') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/discover', component: { render: () => null } }],
  })
  await router.push(path)
  let browse!: ReturnType<typeof useDiscoverBrowse>
  wrapper = mount(
    defineComponent({
      setup() {
        browse = useDiscoverBrowse()
        return () => null
      },
    }),
    { global: { plugins: [router] } },
  )
  await flushPromises()
  return { browse, router }
}

function browseRequests() {
  return api.mock.calls
    .map(([path]) => new URL(path, 'http://test'))
    .filter(({ pathname }) => pathname === browsePath)
    .map(({ searchParams }) => Object.fromEntries(searchParams))
}

function savedSettings() {
  return api.mock.calls
    .filter(([path, init]) => path === settingsPath && init?.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init?.body)) as DiscoverBrowseSettings)
}

beforeEach(() => {
  let settings = defaults
  api.mockImplementation(async (path, init) => {
    const url = new URL(path, 'http://test')
    if (url.pathname === settingsPath) {
      if (init?.method === 'PUT') settings = JSON.parse(String(init.body)) as DiscoverBrowseSettings
      return Response.json(settings)
    }
    if (url.pathname !== browsePath) throw new Error(`Unexpected request: ${path}`)
    return Response.json(browseResponse(Number(url.searchParams.get('page') ?? 1), settings))
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
  api.mockReset()
})

describe('useDiscoverBrowse', () => {
  it('saves a hidden source and refetches page one', async () => {
    const { browse, router } = await openBrowse('/discover?page=3&library=7')
    await browse.toggleSource('guardian')
    await flushPromises()

    expect(savedSettings()).toEqual([{ ...defaults, sourcesOff: ['guardian'] }])
    expect(browseRequests().map(({ page }) => page ?? '1')).toEqual(['3', '1'])
    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(router.currentRoute.value.query.library).toBe('7')
    expect(browseRequests().at(-1)).toMatchObject({ library: '7' })
    expect(browse.page.value).toBe(1)
    expect(browse.response.value?.page).toBe(1)
  })

  it('uses the offered sources even when the Guardian is unavailable', async () => {
    const { browse } = await openBrowse()

    expect(browse.response.value?.offered.sources).toEqual(['for_you', 'npr', 'awards'])
  })

  it('debounces three keystrokes into one page-one request after 300 ms', async () => {
    const { browse, router } = await openBrowse('/discover?page=3')
    vi.useFakeTimers()

    browse.setQuery('d')
    await vi.advanceTimersByTimeAsync(100)
    browse.setQuery('du')
    await vi.advanceTimersByTimeAsync(100)
    browse.setQuery('dune ')
    await vi.advanceTimersByTimeAsync(299)

    expect(browse.q.value).toBe('dune ')
    expect(browseRequests()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()

    expect(browseRequests()).toHaveLength(2)
    expect(browse.q.value).toBe('dune ')
    expect(browseRequests().at(-1)).toMatchObject({ q: 'dune' })
    expect(router.currentRoute.value.query).toEqual({ q: 'dune' })
    expect(browse.response.value?.page).toBe(1)
  })

  it('keeps newer input and its debounce while an earlier search navigation lands', async () => {
    const { browse, router } = await openBrowse()
    vi.useFakeTimers()
    const landing = pendingResponse()
    const started = vi.fn<() => void>()
    router.beforeEach((to) => {
      if (to.query.q !== 'd') return
      started()
      return landing.promise.then(() => true)
    })

    browse.setQuery('d')
    await vi.advanceTimersByTimeAsync(300)
    expect(started).toHaveBeenCalledOnce()
    browse.setQuery('du')
    landing.resolve(new Response())
    await flushPromises()

    expect(router.currentRoute.value.query.q).toBe('d')
    expect(browse.q.value).toBe('du')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()

    expect(router.currentRoute.value.query.q).toBe('du')
    expect(browseRequests().map(({ q }) => q)).toEqual([undefined, 'd', 'du'])
  })

  it('replaces an out-of-range route page with the clamped page without refetching it', async () => {
    api.mockResolvedValueOnce(Response.json(browseResponse(5)))

    const { browse, router } = await openBrowse('/discover?page=9&library=7')

    expect(router.currentRoute.value.query).toEqual({ page: '5', library: '7' })
    expect(browse.page.value).toBe(5)
    expect(browse.response.value?.page).toBe(5)
    expect(browseRequests()).toEqual([{ page: '9', sort: 'newest', library: '7', collider: '1' }])
    expect(browse.loading.value).toBe(false)

    await browse.setPage(4)
    await flushPromises()

    expect(browseRequests().at(-1)).toEqual({ page: '4', sort: 'newest', library: '7', collider: '1' })
    expect(browse.response.value?.page).toBe(4)
  })

  it('retains the previous page until a pending refetch succeeds', async () => {
    const { browse } = await openBrowse()
    const previous = browse.response.value
    const pending = pendingResponse()
    api.mockReturnValueOnce(pending.promise)

    await browse.setPage(2)
    await nextTick()

    expect(browse.loading.value).toBe(true)
    expect(browse.response.value).toBe(previous)

    pending.resolve(Response.json(browseResponse(2)))
    await flushPromises()

    expect(browse.response.value?.page).toBe(2)
    expect(browse.loading.value).toBe(false)
  })

  it('retains the previous page and surfaces a failed refetch', async () => {
    const { browse } = await openBrowse()
    const previous = browse.response.value
    api.mockResolvedValueOnce(new Response(null, { status: 503 }))

    await browse.setPage(2)
    await flushPromises()

    expect(browse.response.value).toBe(previous)
    expect(browse.error.value).toBe(true)
    expect(browse.loading.value).toBe(false)
  })

  it('clears a failed settings save after the next successful refetch', async () => {
    const { browse } = await openBrowse()
    const refetch = pendingResponse()
    api.mockResolvedValueOnce(new Response(null, { status: 503 })).mockReturnValueOnce(refetch.promise)

    await expect(browse.toggleSource('guardian')).resolves.toBe(false)
    expect(browse.error.value).toBe(true)

    refetch.resolve(Response.json(browseResponse(1)))
    await flushPromises()

    expect(browse.error.value).toBe(false)
  })

  it('clears a failed settings save when the next queued save succeeds', async () => {
    const { browse } = await openBrowse()
    const save = pendingResponse()
    const refetch = pendingResponse()
    api
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(defaults))
      .mockReturnValueOnce(save.promise)
      .mockReturnValueOnce(refetch.promise)

    const failedSave = browse.toggleSource('guardian')
    const nextSave = browse.setLibrary(8)
    await failedSave
    expect(browse.error.value).toBe(true)

    save.resolve(Response.json({ ...defaults, libraryId: 8 }))
    await expect(nextSave).resolves.toBe(true)

    expect(browse.error.value).toBe(false)
  })

  it('hydrates route filters and saves awards and library', async () => {
    const { browse, router } = await openBrowse('/discover?page=3&sort=oldest&q=dune&library=7')
    expect(browseRequests()[0]).toEqual({ page: '3', sort: 'oldest', q: 'dune', library: '7', collider: '1' })

    await Promise.all([browse.toggleAward('hugo'), browse.setLibrary(8)])
    await flushPromises()

    expect(savedSettings()).toEqual([
      { ...defaults, awardsOff: ['hugo'] },
      { ...defaults, awardsOff: ['hugo'], libraryId: 8 },
    ])
    expect(router.currentRoute.value.query).toEqual({ sort: 'oldest', q: 'dune', library: '8' })
    expect(browseRequests().at(-1)).toMatchObject({ sort: 'oldest', q: 'dune', library: '8' })
    expect(browse.settings.value).toEqual(savedSettings().at(-1))
  })

  it('keeps NPR off after Back and a second toggle, even before the feed refresh returns', async () => {
    const pages = new Map<string, ReturnType<typeof useDiscoverBrowse>>()
    const page = (name: string) =>
      defineComponent({
        name,
        setup() {
          pages.set(name, useDiscoverBrowse(undefined, true))
          return () => null
        },
      })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/discover', name: 'recommendations', component: page('Feed') },
        { path: '/discover/list/:id', name: 'recommendations-header', component: page('List') },
      ],
    })
    await router.push('/discover?view=lists')
    wrapper = mount(
      { template: '<RouterView v-slot="{ Component }"><KeepAlive><component :is="Component" /></KeepAlive></RouterView>' },
      { global: { plugins: [router] } },
    )
    await flushPromises()
    const feed = pages.get('Feed')!
    await router.push('/discover/list/npr')
    await flushPromises()
    await expect(pages.get('List')!.toggleSource('npr')).resolves.toBe(true)
    expect(browseRequests()).toHaveLength(1)

    const original = api.getMockImplementation()!
    const refresh = pendingResponse()
    api.mockImplementation((path, init) => (path.startsWith(`${browsePath}?`) ? refresh.promise : original(path, init)))
    router.back()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('recommendations')
    expect(feed.settings.value?.sourcesOff).toEqual([])
    expect(browseRequests()).toHaveLength(2)
    await expect(feed.toggleSource('guardian')).resolves.toBe(true)
    expect(savedSettings().at(-1)).toEqual({ ...defaults, sourcesOff: ['npr', 'guardian'] })
    refresh.resolve(Response.json(browseResponse(1, savedSettings().at(-1))))
    await flushPromises()
  })

  it('ignores an older request that finishes after the latest page', async () => {
    const { browse } = await openBrowse()
    const pending = pendingResponse()
    api.mockReturnValueOnce(pending.promise)

    await browse.setPage(2)
    await browse.setPage(3)
    await flushPromises()
    pending.resolve(Response.json(browseResponse(2)))
    await flushPromises()

    expect(browse.response.value?.page).toBe(3)
  })
})

describe('Discover browse API', () => {
  it('encodes a header id and sends only its paging and search fields', async () => {
    api.mockResolvedValueOnce(Response.json({ page: 2, pageCount: 3, header: {} }))

    expect(await fetchDiscoverHeader('npr/sff:2025', { page: 2, q: 'a & b' })).toMatchObject({ page: 2 })
    expect(api).toHaveBeenCalledWith(`${browsePath}/headers/npr%2Fsff%3A2025?page=2&q=a+%26+b`)
  })

  it('reads the server settings', async () => {
    expect(await fetchDiscoverSettings()).toEqual(defaults)
    expect(api).toHaveBeenCalledWith(settingsPath)
  })
})
