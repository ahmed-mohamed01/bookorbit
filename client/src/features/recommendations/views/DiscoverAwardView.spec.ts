import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { Permission, type DiscoverAward, type DiscoverItem } from '@bookorbit/types'
import { absent, browseAnswer, pick, response, shelf } from '../__tests__/fixtures'

const api = vi.hoisted(() => vi.fn<(path: string, init?: RequestInit) => Promise<Response>>())
const user = shallowRef<{ id: number; permissions: string[] } | null>(null)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))
vi.mock('vue-sonner', () => ({
  toast: Object.assign(vi.fn<() => void>(), { success: vi.fn<() => void>(), error: vi.fn<() => void>(), dismiss: vi.fn<() => void>() }),
}))

import DiscoverView from './DiscoverView.vue'
import DiscoverAwardView from './DiscoverAwardView.vue'

const catalogPath = '/api/v1/recommendations/awards'
const requestPath = '/api/v1/book-requests/pairs'
const summaries = Array.from({ length: 71 }, (_, index) => ({ year: 2026 - index, winners: index === 1 ? 0 : index === 61 ? 2 : 1, nominees: 2 }))
const hugo: DiscoverAward = { id: 'hugo', title: 'Hugo Award', category: 'Best Novel', years: summaries }
const nebula: DiscoverAward = { id: 'nebula', title: 'Nebula Award', category: 'Best Novel', years: [{ year: 2024, winners: 1, nominees: 0 }] }
const locusScienceFiction: DiscoverAward = {
  id: 'locus_sf',
  title: 'Locus Award',
  category: 'Science Fiction Novel',
  years: [{ year: 2026, winners: 1, nominees: 0 }],
  about: { summary: 'An award voted on by Locus readers.', details: 'The award recognizes science fiction novels.' },
}
const locusFantasy: DiscoverAward = {
  id: 'locus_fantasy',
  title: 'Locus Award',
  category: 'Fantasy Novel',
  years: [{ year: 2026, winners: 1, nominees: 0 }],
  about: { summary: 'An award for fantasy novels.', details: 'Readers vote for the winner.' },
}
const winner = pick('shared', {
  title: 'Dune',
  reason: { kind: 'award', result: 'winner' },
  awards: [
    { awardId: 'hugo', title: 'Hugo Award', year: 2026, category: 'Best Novel', result: 'winner' },
    { awardId: 'nebula', title: 'Nebula Award', year: 2024, category: 'Best Novel', result: 'nominee' },
  ],
})
const followed = {
  ebook: { ...absent, requestId: 5, requestStatus: 'pending' },
  audiobook: { ...absent, requestId: 6, requestStatus: 'pending' },
} as const
let booksRequested: boolean
let wrapper: VueWrapper | undefined
let catalog: DiscoverAward[]
let destroyHistory: () => void

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function booksFor(award: DiscoverAward, year: number, winners: number, nominees: number): DiscoverItem[] {
  return [
    ...Array.from({ length: winners }, (_, index) =>
      year === 2026 || award.id === 'nebula'
        ? { ...winner, ...(booksRequested ? followed : {}), title: award.id === 'nebula' ? 'Nebula winner' : winner.title }
        : pick(`Winner ${year} ${index + 1}`, { reason: { kind: 'award', result: 'winner' } }),
    ),
    ...Array.from({ length: nominees }, (_, index) => pick(`Nominee ${year} ${index + 1}`, { reason: { kind: 'award', result: 'nominee' } })),
  ]
}

function yearResponse(path: string) {
  const url = new URL(path, 'http://test')
  const selected = catalog.find(({ id }) => url.pathname === `${catalogPath}/${id}/years`)
  if (!selected) throw new Error(`Unexpected award window ${path}`)
  const from = Number(url.searchParams.get('from'))
  const limit = Number(url.searchParams.get('limit'))
  return Response.json({
    years: selected.years
      .filter(({ year }) => year <= from)
      .slice(0, limit)
      .map(({ year, winners, nominees }) => ({ year, items: booksFor(selected, year, winners, nominees) })),
  })
}

async function render(path: string) {
  const history = createWebHistory()
  destroyHistory = history.destroy
  const router = createRouter({
    history,
    routes: [
      { path: '/discover', name: 'recommendations', component: DiscoverView },
      { path: '/discover/awards/:awardId', name: 'recommendations-award', component: DiscoverAwardView },
      { path: '/discover/list/:id', name: 'recommendations-header', component: { template: '<p>List page</p>' } },
    ],
  })
  await router.push(path)
  wrapper = mount(
    { template: '<div class="app-shell-scroll"><RouterView /></div>' },
    {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: {
          PageTitleRow: {
            props: ['title'],
            template: '<h1><slot name="title">{{ title }}</slot></h1><slot name="subtitle" /><slot name="actions" />',
          },
          BookCoverPlaceholder: true,
        },
      },
    },
  )
  return { router, shell: wrapper.element as HTMLElement, page: wrapper }
}

function windows() {
  return api.mock.calls.map(([path]) => path).filter((path) => path.includes('/years?'))
}

const windowPath = (id: string, from: number, limit: number) => `${catalogPath}/${id}/years?from=${from}&limit=${limit}`

function section(year: number) {
  return wrapper!.get(`[data-award-year="${year}"]`)
}

function rect(top: number, height: number): DOMRect {
  return { top, height, bottom: top + height, left: 0, right: 320, width: 320, x: 0, y: top, toJSON: () => ({}) }
}

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  catalog = [hugo, nebula]
  booksRequested = false
  user.value = { id: 1, permissions: [Permission.BookRequestAccess] }
  api.mockReset().mockImplementation(async (path) => {
    if (path.startsWith('/api/v1/recommendations/browse'))
      return Response.json(
        browseAnswer(
          response([shelf('personal', [{ ...winner, reason: null, ...(booksRequested ? followed : {}) }]), shelf('award:hugo', [winner], 'award')]),
        ),
      )
    if (path === '/api/v1/recommendations/latest?books=1') return Response.json({ cards: [], opened: [] })
    if (path === catalogPath) return Response.json({ awards: catalog })
    if (path.includes('/years?')) return yearResponse(path)
    if (path === requestPath) {
      booksRequested = true
      return Response.json({ ebook: { request: { id: 5, status: 'pending' } }, audiobook: { request: { id: 6, status: 'pending' } } })
    }
    return Response.json({})
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const shell = this.closest<HTMLElement>('.app-shell-scroll')
    if (this === shell) return rect(0, 320)
    if (this.tagName === 'NAV') return rect(Math.max(0, 80 - (shell?.scrollTop ?? 0)), 56)
    if (this.dataset.awardYear) {
      const index = Array.from(this.parentElement?.children ?? []).indexOf(this)
      return rect(136 + index * 400 - (shell?.scrollTop ?? 0), 400)
    }
    return rect(0, 0)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'NAV' ? 56 : 0
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, { top, left }: ScrollToOptions) {
      if (top !== undefined) this.scrollTop = top
      if (left !== undefined) this.scrollLeft = left
    },
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  destroyHistory?.()
  user.value = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  document.body.replaceChildren()
})

describe('Discover award view', () => {
  it('distinguishes the Locus awards in the chooser and toggles their descriptions', async () => {
    catalog.push(locusScienceFiction, locusFantasy)
    const { page, router } = await render('/discover/awards/locus_sf')
    await flushPromises()
    expect(page.get('h1').text()).toBe('Locus Award')
    expect(page.text()).toContain('Science Fiction Novel')
    expect(page.text()).toContain(locusScienceFiction.about!.summary)
    const toggle = page.findAll('button').find((button) => button.text() === 'More')!
    expect(toggle.text()).toBe('More')
    const details = page.get(`[id="${toggle.attributes('aria-controls')}"]`)
    expect(details.isVisible()).toBe(false)
    await toggle.trigger('click')
    expect(toggle.text()).toBe('Less')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(details.isVisible()).toBe(true)
    expect(details.text()).toBe(locusScienceFiction.about!.details)
    await toggle.trigger('click')
    expect(details.isVisible()).toBe(false)
    await toggle.trigger('click')

    await page.get('[aria-haspopup="menu"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'Hugo Award',
      'Nebula Award',
      'Locus Award: Science Fiction',
      'Locus Award: Fantasy',
    ])
    options[3]!.click()
    await flushPromises()
    expect(router.currentRoute.value.params.awardId).toBe('locus-award-fantasy')
    expect(page.text()).toContain('Fantasy Novel')
    expect(page.text()).toContain(locusFantasy.about!.summary)
    expect(toggle.text()).toBe('More')
    expect(details.isVisible()).toBe(false)

    await router.replace('/discover/awards/hugo')
    await flushPromises()
    expect(page.find(`[id="${toggle.attributes('aria-controls')}"]`).exists()).toBe(false)
    expect(page.text()).not.toContain(locusFantasy.about!.summary)
  })

  it('lands at a linked 1965 before fetching books and fills the same reserved slots without shifting', async () => {
    const original = api.getMockImplementation()!
    const flight = deferredResponse()
    api.mockImplementation((path) => (path.includes('/years?') ? flight.promise : original(path)))
    const { shell, page } = await render('/discover/awards/hugo?year=1965')
    await flushPromises()
    expect(page.text()).not.toContain('years, back to')
    expect(page.findAll('[data-award-year]')).toHaveLength(71)
    expect(shell.scrollTop).toBe(24480)
    const reserved = section(1965)
      .findAll('li')
      .map(({ element }) => element)
    expect(reserved).toHaveLength(4)
    expect(reserved.map((element) => element.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true', 'true'])
    expect(reserved.map(({ className }) => className)).toEqual([
      expect.stringContaining('h-[9.25rem]'),
      expect.stringContaining('h-[9.25rem]'),
      'h-72',
      'h-72',
    ])
    await vi.waitFor(() => expect(windows()).toEqual([windowPath('hugo', 1966, 3)]))
    shell.dispatchEvent(new Event('scroll'))
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(windows()).toHaveLength(1)
    flight.resolve(yearResponse(windows()[0]!))
    await flushPromises()
    expect(page.get('[aria-current="true"]').text()).toBe('1965')
    expect(section(1965).text()).toContain('Winner 1965 2')
    expect(
      section(1965)
        .findAll('li')
        .every(({ element }, index) => element === reserved[index]),
    ).toBe(true)
    expect(shell.scrollTop).toBe(24480)
  })

  it('loads only after the viewport settles and retries a failed window in place', async () => {
    const original = api.getMockImplementation()!
    const failingStart = windowPath('hugo', 1971, 3)
    api.mockImplementation(async (path) => (path === failingStart ? new Response(null, { status: 503 }) : original(path)))
    const { shell } = await render('/discover/awards/hugo')
    await flushPromises()
    for (const index of [10, 20, 40, 56]) {
      shell.scrollTop = 80 + index * 400
      shell.dispatchEvent(new Event('scroll'))
    }
    await vi.waitFor(() => expect(section(1970).text()).toContain('Retry 1970'))
    expect(windows()).toEqual([failingStart])
    api.mockImplementation(original)
    await section(1970).get('[aria-label*="Retry 1970"]').trigger('click')
    await flushPromises()
    expect(windows()).toEqual([failingStart, failingStart])
    expect(section(1970).text()).toContain('Winner 1970 1')
    expect(shell.scrollTop).toBe(22480)
  })

  it('shows only winners when toggled, including removing years with only nominees from the strip', async () => {
    const { page, router } = await render('/discover/awards/hugo?year=2025')
    await vi.waitFor(() => expect(section(2025).text()).toContain('Nominee 2025 1'), { timeout: 5000 })
    const toggle = page.get('button[aria-pressed]')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(page.find('[data-jump-year="2025"]').exists()).toBe(false)
    expect(page.text()).not.toContain('Nominees')
    expect(section(2026).text()).toContain('Dune')
    await page.get('[data-jump-year="2024"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.year).toBe('2024')
    expect(document.activeElement).toBe(section(2024).get('h2').element)
  })

  it('ignores a previous award response on the current page and refreshes it quietly on return', async () => {
    const original = api.getMockImplementation()!
    const late = deferredResponse()
    api.mockImplementation((path) => (path.startsWith(`${catalogPath}/hugo/years`) ? late.promise : original(path)))
    const { page, router } = await render('/discover/awards/hugo')
    await vi.waitFor(() => expect(windows()).toHaveLength(1))
    await page.get('[aria-haspopup="menu"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.includes('Nebula Award'))
    expect(menuItem).toBeDefined()
    menuItem!.click()
    await vi.waitFor(() => expect(page.text()).toContain('Nebula winner'))
    late.resolve(yearResponse(windows()[0]!))
    await flushPromises()
    expect(page.text()).not.toContain('Dune')
    const refresh = deferredResponse()
    api.mockImplementation((path) => (path.startsWith(`${catalogPath}/hugo/years`) ? refresh.promise : original(path)))
    await router.replace('/discover/awards/hugo')
    await flushPromises()
    expect(page.text()).toContain('Dune')
    await vi.waitFor(() => expect(windows().filter((path) => path.includes('/hugo/'))).toHaveLength(2))
    refresh.resolve(new Response(null, { status: 503 }))
    await flushPromises()
    expect(page.text()).toContain('Dune')
  })

  it('clears the cache on user change and rejects an earlier user’s in-flight years', async () => {
    const original = api.getMockImplementation()!
    const previous = deferredResponse()
    api.mockImplementation((path) => (path.includes('/years?') ? previous.promise : original(path)))
    const { page } = await render('/discover/awards/hugo')
    await vi.waitFor(() => expect(windows()).toHaveLength(1))
    catalog = [{ ...hugo, years: [{ year: 2020, winners: 1, nominees: 0 }] }]
    api.mockImplementation(original)
    user.value = { id: 2, permissions: [] }
    previous.resolve(Response.json({ years: [{ year: 2026, items: [winner] }] }))
    await vi.waitFor(() => expect(section(2020).text()).toContain('Winner 2020 1'))
    expect(page.text()).not.toContain('Dune')
    expect(page.find('[data-award-year="2026"]').exists()).toBe(false)
    expect(page.find('[aria-label^="Request Winner"]').exists()).toBe(false)
  })

  it.each(['unknown', 'booker'])('explains when %s has no archive and links Back to Discover', async (id) => {
    const { page } = await render(`/discover/awards/${id}`)
    await flushPromises()
    expect(page.text()).toContain('No years are available for this award.')
    expect(page.get('a[href="/discover"]').text()).toContain('Back to Discover')
    expect(windows()).toEqual([])
  })

  it("uses the award's own icon for its archive heading, and its winners", async () => {
    const archive = await render('/discover/awards/hugo')
    await vi.waitFor(() => expect(section(2026).text()).toContain('Dune'))
    expect(archive.page.find('h1 .lucide-award-hugo').exists()).toBe(true)
    expect(section(2026).find('li .lucide-award-hugo').exists()).toBe(true)
  })

  it('shows both award links in a book sheet and restores the Discover shelf on browser Back', async () => {
    const { page, router } = await render('/discover?view=lists')
    await flushPromises()
    page.get('[data-discover-scroll]').element.scrollTop = 130
    await page.get('[data-discover-shelf="award:hugo"] [data-discover-work]').trigger('click')
    await flushPromises()
    const hugoLink = document.querySelector<HTMLAnchorElement>('a[href="/discover/awards/hugo-award?year=2026"]')
    expect(hugoLink?.getAttribute('aria-label')).toContain('2026 · Winner · Best Novel')
    expect(document.querySelector('a[href="/discover/awards/nebula-award?year=2024"]')?.getAttribute('aria-label')).toContain(
      '2024 · Nominee · Best Novel',
    )
    hugoLink!.click()
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/discover/awards/hugo-award?year=2026'))
    router.back()
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/discover?view=lists'))
    await flushPromises()
    expect(page.get('[data-discover-scroll]').element.scrollTop).toBe(130)
    expect(document.querySelector('[role="dialog"] a[href="/discover/awards/hugo-award?year=2026"]')).not.toBeNull()
  })

  it('restores the For you shelf, its panel and its place on browser Back from an award', async () => {
    const { page, router } = await render('/discover')
    await flushPromises()
    page.get('[data-discover-scroll]').element.scrollTop = 130
    await page.get('[data-discover-shelf="personal"] [data-discover-work]').trigger('click')
    await flushPromises()
    document.querySelector<HTMLAnchorElement>('[role="dialog"] a[href="/discover/awards/hugo-award?year=2026"]')!.click()
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/discover/awards/hugo-award?year=2026'))
    router.back()
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/discover'))
    await flushPromises()
    expect(page.get('[data-discover-scroll]').element.scrollTop).toBe(130)
    expect(document.querySelector('[role="dialog"] a[href="/discover/awards/hugo-award?year=2026"]')).not.toBeNull()
  })

  it.each(['recommendations', 'award'] as const)('shares a request from %s across both pages before a quiet refresh returns', async (source) => {
    const home = source === 'recommendations' ? '/discover' : '/discover/awards/hugo'
    const other = source === 'recommendations' ? '/discover/awards/hugo' : '/discover'
    const { page, router } = await render(other)
    await vi.waitFor(() => expect(page.find('[aria-label="Request Dune, ebook and audiobook"]').exists()).toBe(true))
    await router.push(home)
    await vi.waitFor(() => expect(page.find('[aria-label="Request Dune, ebook and audiobook"]').exists()).toBe(true))
    await page.get('[aria-label="Request Dune, ebook and audiobook"]').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('Requested')
    const original = api.getMockImplementation()!
    const refresh = deferredResponse()
    api.mockImplementation((path) =>
      path.startsWith('/api/v1/recommendations/browse') || path.includes('/years?') ? refresh.promise : original(path),
    )
    await router.push(other)
    await vi.waitFor(() => expect(page.text()).toContain('Requested'))
    expect(page.find('[aria-label="Request Dune, ebook and audiobook"]').exists()).toBe(false)
    expect(api.mock.calls.filter(([path]) => path === requestPath)).toHaveLength(1)
    refresh.resolve(new Response(null, { status: 503 }))
  })

  it('keeps a completed request when an older award window arrives afterward', async () => {
    const send = deferredResponse()
    const window = deferredResponse()
    const original = api.getMockImplementation()!
    api.mockImplementation((path) => {
      if (path === requestPath) return send.promise
      if (path.includes('/years?')) return window.promise
      return original(path)
    })
    const { page, router } = await render('/discover')
    await flushPromises()
    await page.get('[aria-label="Request Dune, ebook and audiobook"]').trigger('click')
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith(requestPath, expect.anything()))
    await router.push('/discover/awards/hugo')
    await vi.waitFor(() => expect(windows()).toHaveLength(1))
    send.resolve(Response.json({ ebook: { request: { id: 5, status: 'pending' } }, audiobook: { request: { id: 6, status: 'pending' } } }))
    await flushPromises()
    window.resolve(yearResponse(windows()[0]!))
    await flushPromises()
    expect(section(2026).text()).toContain('Requested')
    expect(section(2026).find('[aria-label="Request Dune, ebook and audiobook"]').exists()).toBe(false)
  })

  it('marks award books the reader has read and keeps their normal actions', async () => {
    catalog = [{ ...nebula, years: [{ year: 2024, winners: 1, nominees: 2 }] }]
    const original = api.getMockImplementation()!
    api.mockImplementation(async (path) =>
      path.includes('/years?')
        ? Response.json({
            years: [
              {
                year: 2024,
                items: [
                  pick('Read winner', { read: true, reason: { kind: 'award', result: 'winner' } }),
                  pick('Read nominee', { read: true, reason: { kind: 'award', result: 'nominee' }, ...followed }),
                  pick('Unread nominee', { reason: { kind: 'award', result: 'nominee' } }),
                ],
              },
            ],
          })
        : original(path),
    )
    await render('/discover/awards/nebula')
    await vi.waitFor(() => expect(section(2024).text()).toContain('Unread nominee'))
    const year = section(2024)
    expect(year.findAll('[data-discover-read]').map((mark) => mark.text())).toEqual(['Read', 'Read'])
    expect(year.find('[aria-label="Details for Read winner, award winner, read"]').exists()).toBe(true)
    expect(year.find('[aria-label="Details for Unread nominee"]').exists()).toBe(true)
    expect(year.find('[aria-label="Request Read winner, ebook and audiobook"]').exists()).toBe(true)
    expect(year.text()).toContain('Requested')
    expect(year.find('[aria-label="Request Read nominee, ebook and audiobook"]').exists()).toBe(false)
  })

  it('sends Not interested from the award book sheet through the shared dismissal action', async () => {
    const dismissalPath = '/api/v1/recommendations/dismissals'
    const original = api.getMockImplementation()!
    api.mockImplementation((path, init) =>
      path === dismissalPath ? Promise.resolve(Response.json({ workKey: winner.workKey })) : original(path, init),
    )
    await render('/discover/awards/hugo-award')
    await vi.waitFor(() => expect(section(2026).find('[aria-label="Details for Dune, award winner"]').exists()).toBe(true))
    await section(2026).get('[aria-label="Details for Dune, award winner"]').trigger('click')
    await flushPromises()
    document.querySelector<HTMLButtonElement>('button[aria-label="Not interested in Dune"]')!.click()
    await flushPromises()

    expect(api).toHaveBeenCalledWith(dismissalPath, expect.objectContaining({ method: 'POST' }))
    const request = api.mock.calls.find(([path]) => path === dismissalPath)?.[1]
    expect(JSON.parse(String(request?.body))).toMatchObject({ title: 'Dune' })
    expect(document.querySelector('button[aria-label="Not interested in Dune"]')).toBeNull()
    expect(section(2026).find('[aria-label="Details for Dune, award winner"]').exists()).toBe(false)
    expect(section(2026).text()).toContain('Nominee 2026 1')
  })

  it('opens an old link by award id at its readable address', async () => {
    const { router } = await render('/discover/awards/clarke?year=1990')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/discover/awards/arthur-c-clarke-award')
    expect(router.currentRoute.value.query).toEqual({ year: '1990' })
  })
})
