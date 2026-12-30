import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { nextTick, reactive, shallowRef } from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import {
  Permission,
  PERSONAL_RATING_VALUES,
  type DiscoverBrowseResponse,
  type DiscoverBrowseSettings,
  type DiscoverCriticReview,
  type DiscoverLatestResponse,
  type DiscoverOpinionsResponse,
  type RecommendationsResponse,
} from '@bookorbit/types'
import { absent, browseAnswer, defaultBrowseSettings, offered, pick, response, shelf } from '../__tests__/fixtures'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  error: vi.fn<(message: string) => void>(),
  success: vi.fn<(message: string) => void>(),
  dismiss: vi.fn<(id: string | number) => void>(),
  toast: vi.fn<(message: string, options: { description?: string; action?: { label: string; onClick: () => void } }) => number>(),
}))
const user = shallowRef<{ id: number; permissions: string[]; settings?: { showBookRequests?: boolean } } | null>(null)

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api: mocks.api }))
vi.mock('vue-sonner', () => ({ toast: Object.assign(mocks.toast, { error: mocks.error, success: mocks.success, dismiss: mocks.dismiss }) }))

import DiscoverBrowseBar from '../components/DiscoverBrowseBar.vue'
import DiscoverCard from '../components/DiscoverCard.vue'
import DiscoverView from './DiscoverView.vue'

const nova = pick('nova', {
  title: 'Nova',
  subtitle: 'A novel',
  authors: ['Samuel Delany'],
  seriesName: 'The Cradle Series',
  seriesIndex: '2',
  coverUrl: 'https://images.example.test/nova.jpg',
  language: 'english',
  year: 1968,
  description: 'A space opera.',
  reason: { kind: 'seeds', seedTitle: 'Dune', otherSeedCount: 2 },
})
const award = shelf('award:hugo', [{ ...nova, reason: { kind: 'award', result: 'winner' } }], 'award', 'Hugo Award 2026')
const picks = shelf('personal', [nova, pick('Emma')])
const because = shelf('because', [nova], 'because_you_read')
const key = '12345678000000000000000000000000'
const requestPath = '/api/v1/book-requests/pairs'
const writes = () => mocks.api.mock.calls.filter(([path]) => path === requestPath)
const summaryCalls = () => mocks.api.mock.calls.filter(([path]) => path === '/api/v1/book-requests/summary')
const browsePath = '/api/v1/recommendations/browse'
const reads = () => mocks.api.mock.calls.filter(([path]) => path.startsWith(browsePath))
const opinionReads = () => mocks.api.mock.calls.filter(([path]) => path.startsWith('/api/v1/recommendations/opinions?'))
const dismissals = () => mocks.api.mock.calls.filter(([path]) => path.startsWith('/api/v1/recommendations/dismissals'))
const refused = () => Response.json({ message: 'Destination is unavailable' }, { status: 400 })
const submitted = () => Response.json({ ebook: { request: { id: 12, status: 'pending' } }, audiobook: { request: { id: 13, status: 'pending' } } })

let browseOverrides: Partial<DiscoverBrowseResponse>
let settings: DiscoverBrowseSettings
let answer: RecommendationsResponse
let wrapper: VueWrapper | undefined

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const guardianReview: DiscoverCriticReview = {
  source: 'guardian',
  title: 'Reading Nova today',
  url: 'https://www.theguardian.com/books/nova',
  stars: 4,
  publishedAt: '2026-12-13T00:00:00Z',
}
const audibleRatings = { rating: 4.9, count: 318_946, url: 'https://www.audible.com/pd/nova' }
const summaryPoints = ['Readers praise the prose.', 'Some readers found the pacing slow.']
const opinionsAnswer: DiscoverOpinionsResponse = {
  audible: audibleRatings,
  critics: [guardianReview],
  summaryState: 'ready',
  summary: { points: summaryPoints, audibleReviews: 8, criticReviews: 2 },
}
const noOpinions: DiscoverOpinionsResponse = { audible: null, critics: [], summary: null, summaryState: 'nothing' }

function mockBrowseOnce(reply: Promise<Response>) {
  const original = mocks.api.getMockImplementation()!
  let used = false
  mocks.api.mockImplementation((path, init) => {
    if (used || !path.startsWith(browsePath)) return original(path, init)
    used = true
    return reply
  })
}

function mockOpinions(reply: (path: string) => Promise<Response>) {
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation((path, init) => (path.startsWith('/api/v1/recommendations/opinions?') ? reply(path) : original(path, init)))
}

const allLists = { view: 'lists' }
const emptyLatest: DiscoverLatestResponse = {
  rankedAt: '2026-12-26T00:00:00.000Z',
  personal: 'ready',
  restricted: false,
  cards: [],
  opened: [],
}

function render(query: Record<string, string> = {}) {
  const route = reactive({ path: '/discover', query: { ...query } as Record<string, string | undefined>, hash: '' })
  async function navigate({ query }: { query: Record<string, string> }) {
    route.query = query
  }
  wrapper = mount(DiscoverView, {
    attachTo: document.body,
    global: {
      provide: {
        [routeLocationKey as symbol]: route,
        [routerKey as symbol]: { replace: navigate, push: navigate },
      },
      stubs: {
        PageTitleRow: { props: ['title'], template: '<div><h1>{{ title }}</h1><slot name="facts" /><slot name="subtitle" /></div>' },
        RouterLink: RouterLinkStub,
        BookCoverPlaceholder: { template: '<span data-testid="generated-cover" />' },
      },
    },
  })
  return wrapper
}

function unmount() {
  wrapper?.unmount()
  wrapper = undefined
}

function button(label: string, within: ParentNode = document.body): HTMLButtonElement {
  const match = [...within.querySelectorAll('button')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent?.trim()) === label || el.firstElementChild?.firstElementChild?.textContent === label,
  )
  if (!match) throw new Error(`Button not found: ${label}`)
  return match!
}

function sheet(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-slot="sheet-content"]')
  expect(element).not.toBeNull()
  return element!
}

async function click(element: HTMLButtonElement) {
  element.focus()
  element.click()
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  resetLibraries()
  user.value = { id: 1, permissions: [Permission.BookRequestAccess] }
  answer = response([picks, because, award])
  settings = defaultBrowseSettings
  browseOverrides = {}
  mocks.api.mockImplementation(async (path, init) => {
    if (path.startsWith(browsePath)) {
      const page = Number(new URL(path, 'http://test').searchParams.get('page') ?? 1)
      return Response.json({ ...browseAnswer(answer, page, settings), ...browseOverrides })
    }
    if (path === '/api/v1/recommendations/settings') {
      if (init?.method === 'PUT') {
        settings = JSON.parse(String(init.body)) as DiscoverBrowseSettings
        delete browseOverrides.settings
      }
      return Response.json(settings)
    }
    if (path === '/api/v1/recommendations/latest?books=1') return Response.json(emptyLatest)
    if (path.startsWith('/api/v1/recommendations/latest/cards/')) {
      if (path.endsWith('/opened')) return new Response(null, { status: 204 })
      return new Response(null, { status: 404 })
    }
    if (path === '/api/v1/recommendations/awards') return Response.json({ awards: [] })
    if (path === '/api/v1/libraries') return Response.json([])
    if (path === requestPath) return submitted()
    if (path === '/api/v1/book-requests/summary') return Response.json({})
    throw new Error(`Unexpected API call ${path}`)
  })
})

afterEach(() => {
  unmount()
  user.value = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Discover page', () => {
  const taste = { id: '89a165e4-2abd-4b1c-b36f-17017d2a3fd8', name: 'Quiet mysteries', hidden: false, shares: '', core: [], also: [] }
  const tastePath = '/api/v1/recommendations/tastes'
  const reviewsPath = '/api/v1/recommendations/my-reviews'
  const rankingPath = '/api/v1/recommendations/taste-ranking'
  const tasteRow = `[data-discover-shelf="taste:${taste.id}"]`

  function mockTastes({
    entries = [taste],
    ranking = true,
    available = undefined as boolean | undefined,
    hide = Promise.resolve(Response.json({ ...taste, hidden: true })),
  } = {}) {
    answer = response([
      shelf(`taste:${taste.id}`, [pick('The Glass Violin'), pick('The Orchard Cipher')], 'genre', taste.name),
      shelf('outside-usual', [pick('The Brass Moon')], 'genre', 'Outside your usual'),
    ])
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (path, init) => {
      if (path === tastePath) return Response.json({ tastes: entries, alone: [], unknown: [], builtAt: null })
      if (path === rankingPath) return Response.json({ enabled: ranking, connectionId: 2, model: 'match-small' })
      if (path === reviewsPath) return Response.json({ enabled: init?.method !== 'PUT', available: available ?? ranking })
      if (path === `${tastePath}/${taste.id}`) return String(init?.body).includes('true') ? hide : Response.json(taste)
      return original(path, init)
    })
  }

  it('hides a taste row immediately and serializes Undo after the hide request', async () => {
    const hide = deferredResponse()
    mockTastes({ hide: hide.promise })
    const page = render()
    await flushPromises()
    expect(page.get('[data-discover-shelf="outside-usual"]').text()).not.toContain('Not my taste')
    await click(button('Not my taste', page.get(tasteRow).element))
    expect(page.find(tasteRow).exists()).toBe(false)
    const action = mocks.toast.mock.calls.at(-1)?.[1].action
    expect(action?.label).toBe('Undo')
    action?.onClick()
    const writes = () => mocks.api.mock.calls.filter(([path]) => path === `${tastePath}/${taste.id}`)
    expect(writes().map(([, init]) => init?.body)).toEqual(['{"hidden":true}'])
    hide.resolve(Response.json({ ...taste, hidden: true }))
    await flushPromises()
    expect(writes().map(([, init]) => init?.body)).toEqual(['{"hidden":true}', '{"hidden":false}'])
    expect(page.find(tasteRow).exists()).toBe(true)
  })

  it('restores the row and shows an error if hiding it fails', async () => {
    mockTastes({ hide: Promise.resolve(refused()) })
    const page = render()
    await flushPromises()
    await click(button('Not my taste', page.get(tasteRow).element))
    expect(page.find(tasteRow).exists()).toBe(true)
    expect(mocks.error).toHaveBeenCalledOnce()
  })

  const shownPath = `${reviewsPath}/shown`
  const notice = '[data-discover-reviews-notice]'
  const shownCalls = () => mocks.api.mock.calls.filter(([path]) => path === shownPath)

  function mockUnshown({ shown = () => Response.json({}), save = () => Response.json({ enabled: false, available: true, shown: true }) } = {}) {
    mockTastes()
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (path, init) => {
      if (path === shownPath) return shown()
      if (path === reviewsPath) return init?.method === 'PUT' ? save() : Response.json({ enabled: true, available: true, shown: false })
      return original(path, init)
    })
  }

  /** Stands in for the browser saying whether the notice is on screen. */
  function watchNotice(onScreen: boolean) {
    let report = () => {}
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          if (!target.hasAttribute('data-discover-reviews-notice')) return
          report = () => this.callback([{ isIntersecting: true }])
          if (onScreen) report()
        }
        unobserve() {}
        disconnect() {}
      },
    )
    return () => report()
  }

  it('tells a reader once that their reviews are sent, and marks it when it is on screen', async () => {
    watchNotice(true)
    mockUnshown()
    const page = render()
    await flushPromises()
    expect(page.get(notice).text()).toContain("sent to your server's AI")
    expect(shownCalls().map(([, init]) => init?.method)).toEqual(['POST'])
    await click(button('OK', page.get(notice).element))
    expect(page.find(notice).exists()).toBe(false)
    expect(shownCalls()).toHaveLength(1)
    expect(mocks.api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toEqual([])
  })

  it('turns reviews off from the notice', async () => {
    mockUnshown()
    const page = render()
    await flushPromises()
    await click(button('Turn off', page.get(notice).element))
    expect(mocks.api).toHaveBeenCalledWith(reviewsPath, expect.objectContaining({ method: 'PUT', body: '{"enabled":false}' }))
    expect(page.find(notice).exists()).toBe(false)
  })

  it('keeps the notice when turning off fails', async () => {
    mockUnshown({ save: refused })
    const page = render()
    await flushPromises()
    await click(button('Turn off', page.get(notice).element))
    expect(page.find(notice).exists()).toBe(true)
    expect(mocks.error).toHaveBeenCalledOnce()
  })

  it('does not mark the notice as shown before it is on screen', async () => {
    const bringIntoView = watchNotice(false)
    mockUnshown()
    const page = render()
    await flushPromises()
    expect(page.find(notice).exists()).toBe(true)
    expect(shownCalls()).toHaveLength(0)
    bringIntoView()
    await flushPromises()
    expect(shownCalls()).toHaveLength(1)
  })

  it('shows no notice to a reader who has been told', async () => {
    mockTastes()
    const page = render()
    await flushPromises()
    expect(page.find(notice).exists()).toBe(false)
  })

  it('shows review and taste switches in the bar and saves each separately', async () => {
    mockTastes({ entries: [{ ...taste, hidden: true }] })
    const page = render()
    await flushPromises()
    expect(page.find(tasteRow).exists()).toBe(false)
    expect(mocks.api.mock.calls.some(([path]) => path === rankingPath)).toBe(false)
    await click(button('Your picks'))
    const reviews = button('Use my reviews for picks')
    const tasteSwitch = button(taste.name)
    expect(reviews.getAttribute('role')).toBe('switch')
    expect(reviews.getAttribute('aria-checked')).toBe('true')
    expect(document.getElementById(reviews.getAttribute('aria-describedby')!)?.textContent).toContain("server's AI service")
    expect(tasteSwitch.getAttribute('aria-checked')).toBe('false')
    await click(reviews)
    await click(tasteSwitch)
    expect(reviews.getAttribute('aria-checked')).toBe('false')
    expect(tasteSwitch.getAttribute('aria-checked')).toBe('true')
    expect(mocks.api).toHaveBeenCalledWith(reviewsPath, expect.objectContaining({ method: 'PUT', body: '{"enabled":false}' }))
    expect(page.find(tasteRow).exists()).toBe(true)
  })

  it('opens Your picks from View options in the 375 px sheet', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
      matches: query.includes('max-width') && Number(query.match(/([\d.]+)px/)?.[1]) >= 375,
    }))
    try {
      mockTastes()
      render()
      await flushPromises()
      const menu = button('View options')
      menu.focus()
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flushPromises()
      const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === 'Your picks')
      expect(menuItem).toBeDefined()
      menuItem?.click()
      await flushPromises()
      const panel = sheet()
      expect(panel.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
      expect(button(taste.name, panel).getAttribute('role')).toBe('switch')
      await click(button('Close', panel))
      expect(document.activeElement).toBe(menu)
    } finally {
      media.mockRestore()
    }
  })

  it('shows the review switch to a reader with no tastes while their notes may be sent', async () => {
    mockTastes({ entries: [] })
    render()
    await flushPromises()
    await click(button('Your picks'))
    expect(button('Use my reviews for picks').getAttribute('aria-checked')).toBe('true')
    expect(mocks.api.mock.calls.some(([path]) => path === rankingPath)).toBe(false)
  })

  it('keeps the taste switches but drops the review switch while notes would not be sent', async () => {
    mockTastes({ available: false })
    render()
    await flushPromises()
    await click(button('Your picks'))
    expect(button(taste.name).getAttribute('role')).toBe('switch')
    expect(document.body.textContent).not.toContain('Use my reviews for picks')
    expect(document.body.textContent).not.toContain("server's AI service")
  })

  it('keeps Your picks out of the bar when tastes are empty or the admin ranking switch is off', async () => {
    mockTastes({ entries: [], ranking: false })
    render()
    await flushPromises()
    expect(() => button('Your picks')).toThrow('Button not found')
    unmount()

    user.value = { id: 2, permissions: [Permission.ManageAppSettings] }
    mockTastes({ ranking: false })
    render()
    await flushPromises()
    expect(() => button('Your picks')).toThrow('Button not found')
    expect(mocks.api).toHaveBeenCalledWith(rankingPath, undefined)
  })

  const picksSpace = '[data-discover-picks-space]'

  it('holds the place of Your picks from the first paint, out of reach until there is something to offer', async () => {
    user.value = { id: 41, permissions: [Permission.BookRequestAccess] }
    mockTastes()
    const page = render()
    const space = page.get(picksSpace)
    expect(space.text()).toBe('Your picks')
    expect(space.attributes('aria-hidden')).toBe('true')
    expect(space.element.tagName).toBe('SPAN')
    expect(space.classes()).toEqual(expect.arrayContaining(['invisible', 'max-md:hidden', 'h-8', 'px-2.5']))
    await flushPromises()
    expect(page.find(picksSpace).exists()).toBe(false)
    expect(button('Your picks').classList).toContain('h-8')
  })

  it('leaves no gap on later visits once there turned out to be nothing to offer', async () => {
    user.value = { id: 42, permissions: [Permission.BookRequestAccess] }
    mockTastes({ entries: [], ranking: false })
    const page = render()
    await flushPromises()
    expect(page.find(picksSpace).exists()).toBe(true)
    unmount()

    const again = render()
    expect(again.find(picksSpace).exists()).toBe(false)
    await flushPromises()
    expect(again.find(picksSpace).exists()).toBe(false)
  })

  it('keeps the shared recommendation first on For you for a fallback build', async () => {
    const fallback = browseAnswer(answer)
    browseOverrides.pinned = [
      {
        id: 'highly_recommended',
        kind: 'highly_recommended',
        source: 'top_picks',
        title: 'Highly recommended',
        year: null,
        items: [pick('Shared pick'), pick('Owned pick', { ebook: { ...absent, ownedBookId: 7 } }), pick('Read pick', { read: true })],
        total: 3,
      },
      ...fallback.pinned,
    ]
    const page = render()
    await flushPromises()
    expect(page.findAll('[data-discover-shelf]').map((row) => row.attributes('data-discover-shelf'))).toEqual([
      'highly_recommended',
      'personal',
      'because',
    ])
    const shared = page.get('[data-discover-shelf="highly_recommended"]')
    expect(shared.findAll('[data-discover-work]').map((book) => book.attributes('data-discover-work'))).toEqual(['Shared pick'])
    unmount()
    const lists = render(allLists)
    await flushPromises()
    expect(lists.find('[data-discover-shelf="highly_recommended"]').exists()).toBe(false)
  })

  it('names each Audie shelf by its category', async () => {
    answer = response([
      shelf('award:audie_fantasy', [nova], 'award', 'Audie Award 2026'),
      shelf('award:audie_year', [nova], 'award', 'Audie Award 2026'),
    ])
    const page = render(allLists)
    await flushPromises()
    expect(page.get('[data-discover-shelf="award:audie_fantasy"] h2').text()).toContain('Audie Award: Fantasy 2026')
    expect(page.get('[data-discover-shelf="award:audie_year"] h2').text()).toContain('Audie Award: Audiobook of the Year 2026')
  })

  it('shows both Locus shelves and uses the normal award rows in book details', async () => {
    const locus = {
      ...nova,
      reason: { kind: 'award', result: 'winner' } as const,
      awards: [
        { awardId: 'locus_sf', title: 'Locus Award', year: 2026, category: 'Science Fiction Novel', result: 'winner' },
        { awardId: 'locus_fantasy', title: 'Locus Award', year: 2026, category: 'Fantasy Novel', result: 'nominee' },
      ] satisfies typeof nova.awards,
    }
    answer = response([
      shelf('award:locus_sf', [locus], 'award', 'Locus Award 2026'),
      shelf('award:locus_fantasy', [locus], 'award', 'Locus Award 2026'),
    ])
    const page = render(allLists)
    await flushPromises()
    for (const [id, name] of [
      ['locus_sf', 'Science Fiction'],
      ['locus_fantasy', 'Fantasy'],
    ]) {
      expect(page.get(`[data-discover-shelf="award:${id}"] h2`).text()).toContain(`Locus Award: ${name} 2026`)
    }
    await click(button('Details for Nova, award winner', page.get('[data-discover-shelf="award:locus_sf"]').element))
    const awardRows = page.findAllComponents(RouterLinkStub).filter((link) => {
      const to = link.props('to')
      return typeof to === 'object' && to.name === 'recommendations-award'
    })
    expect(awardRows.map((link) => link.props('to'))).toEqual([
      { name: 'recommendations-award', params: { awardId: 'locus-award-science-fiction' }, query: { year: '2026' } },
      { name: 'recommendations-award', params: { awardId: 'locus-award-fantasy' }, query: { year: '2026' } },
    ])
    expect(awardRows[0]?.text()).toContain('Winner')
    expect(awardRows[0]?.classes()).not.toContain('border')
    expect(awardRows[0]?.find('[data-award-medal="gold"] svg').exists()).toBe(true)
    expect(awardRows[1]?.text()).toContain('Nominee')
    expect(awardRows[1]?.find('[data-award-medal="silver"] svg').exists()).toBe(true)
  })

  const openReviews = async (page: VueWrapper) => {
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
  }
  const opinions = () => sheet().querySelector<HTMLElement>('[data-discover-opinions]')!

  it('shows About above the reviews on one page, and asks for the AI summary once', async () => {
    mockOpinions(async (path) =>
      Response.json(path.endsWith('&summary=skip') ? { ...opinionsAnswer, summary: null, summaryState: 'deferred' } : opinionsAnswer),
    )
    answer = response([shelf('personal', [{ ...nova, description: 'A ship and its crew.' }])])
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(sheet().querySelector('[role="tab"]')).toBeNull()
    const about = sheet().querySelector('section[aria-label="About"] p')!
    expect(about.compareDocumentPosition(opinions()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The sources first; the summary only because they came without it.
    expect(opinionReads().map(([path]) => path)).toEqual([
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany&summary=skip',
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany',
    ])
    expect(opinions().textContent).toContain(summaryPoints[0])
    await click(button('Close', sheet()))
    await openReviews(page)
    expect(opinionReads()).toHaveLength(2)
    expect(sheet().querySelector('[data-discover-actions]')).not.toBeNull()
  })

  it('asks for no AI summary when the saved one is up to date', async () => {
    mockOpinions(async () => Response.json(opinionsAnswer))
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(opinionReads()).toHaveLength(1)
    expect(opinions().textContent).toContain(summaryPoints[0])
  })

  it('asks once more without the summary flag when an earlier server refuses it', async () => {
    mockOpinions(async (path) => (path.endsWith('&summary=skip') ? new Response(null, { status: 400 }) : Response.json(opinionsAnswer)))
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(opinionReads()).toHaveLength(2)
    expect(opinions().textContent).toContain(summaryPoints[0])
  })

  it('keeps the shown reviews when writing the summary fails and tries again when the book opens again', async () => {
    let fullReads = 0
    mockOpinions(async (path) => {
      if (path.endsWith('&summary=skip')) return Response.json({ ...opinionsAnswer, summary: null, summaryState: 'deferred' })
      fullReads += 1
      return fullReads === 1 ? new Response(null, { status: 502 }) : Response.json(opinionsAnswer)
    })
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(fullReads).toBe(1)
    expect(opinions().textContent).toContain(guardianReview.title)
    await click(button('Close', sheet()))
    await openReviews(page)
    expect(fullReads).toBe(2)
    expect(opinions().textContent).toContain(summaryPoints[0])
  })

  it('reuses a pending lookup and keeps different books and readers separate', async () => {
    const flight = deferredResponse()
    mockOpinions(async (path) => {
      if (path.includes('title=Nova') && user.value?.id === 1) return flight.promise
      return Response.json(noOpinions)
    })
    answer = response([shelf('personal', [nova, pick('Emma', { authors: ['Jane Austen'] })])])
    const page = render()
    await flushPromises()
    const personal = page.get('[data-discover-shelf="personal"]').element
    await openReviews(page)
    await click(button('Close', sheet()))
    await openReviews(page)
    expect(opinionReads()).toHaveLength(1)
    expect(opinions().textContent).toBe('Looking for reviews…')

    await click(button('Close', sheet()))
    await click(button('Details for Emma', personal))
    expect(opinions().textContent).toBe('No reviews found')
    expect(opinionReads()[1]).toEqual(['/api/v1/recommendations/opinions?title=Emma&author=Jane+Austen&summary=skip'])

    await click(button('Close', sheet()))
    user.value = { id: 2, permissions: [Permission.BookRequestAccess] }
    flight.resolve(Response.json(opinionsAnswer))
    await flushPromises()
    await openReviews(page)
    expect(opinionReads()).toHaveLength(3)
    expect(sheet().textContent).not.toContain(guardianReview.title)
  })

  it.each(['ai_off', 'limit', 'failed'] as const)('shows critics without an AI summary when the summary is %s', async (summaryState) => {
    mockOpinions(async () => Response.json({ ...opinionsAnswer, summaryState }))
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(opinions().textContent).toContain(guardianReview.title)
    expect(opinions().textContent).not.toContain(summaryPoints[0])
    expect(opinions().textContent?.includes('Summary limit reached this month')).toBe(summaryState === 'limit')
  })

  it('says "No reviews found" for a server without the route, and does not ask again', async () => {
    mockOpinions(async () => new Response(null, { status: 404 }))
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(opinions().textContent).toBe('No reviews found')
    await click(button('Close', sheet()))
    await openReviews(page)
    expect(opinionReads()).toHaveLength(1)
  })

  it.each([
    ['server error', async () => new Response(null, { status: 502 })],
    ['network error', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('says the reviews could not be loaded on a %s and asks again only when told', async (_state, reply) => {
    mockOpinions(reply)
    const page = render()
    await flushPromises()
    await openReviews(page)
    expect(opinions().textContent).toContain('Could not load the reviews')
    expect(opinions().textContent).not.toContain('No reviews found')
    expect(opinionReads()).toHaveLength(1)

    await click(button('Retry', opinions()))
    expect(opinionReads()).toHaveLength(2)
    expect(opinions().textContent).toContain('Could not load the reviews')

    mockOpinions(async () => Response.json(opinionsAnswer))
    await click(button('Retry', opinions()))
    expect(opinions().textContent).toContain(guardianReview.title)
    expect(opinionReads()).toHaveLength(3)
  })

  it('keeps the focus in the reviews while Retry asks again, and after the answer', async () => {
    mockOpinions(async () => new Response(null, { status: 502 }))
    const page = render()
    await flushPromises()
    await openReviews(page)
    const flight = deferredResponse()
    mockOpinions(async () => flight.promise)
    const retry = button('Retry', opinions())
    await click(retry)
    expect(retry.isConnected).toBe(true)
    expect(document.activeElement).toBe(retry)
    expect(retry.getAttribute('aria-disabled')).toBe('true')
    expect(opinions().querySelector('[role="alert"]')?.textContent).toContain('Looking for reviews…')
    await click(retry)
    expect(opinionReads()).toHaveLength(2)

    flight.resolve(Response.json(opinionsAnswer))
    await flushPromises()
    expect(opinions().textContent).toContain(guardianReview.title)
    expect(document.activeElement).toBe(opinions())
  })

  it('opens a book its readers also liked over this one, and Back returns to the same place', async () => {
    const salt = pick('salt', { title: 'Salt and Clockwork', authors: ['I. Marlow'] })
    mockOpinions(async (path) =>
      Response.json(
        path.includes('title=Nova')
          ? { ...noOpinions, reddit: { summary: 'Calm.', threads: [], otherComments: [], alsoLiked: [{ book: salt, threads: 5 }] } }
          : noOpinions,
      ),
    )
    const page = render()
    await flushPromises()
    await openReviews(page)
    await click(button('More of what Reddit says', sheet()))
    await click(sheet().querySelector<HTMLButtonElement>('[data-also-liked]')!)
    const title = () => sheet().querySelector('h2')?.textContent
    expect(title()).toBe('Salt and Clockwork')
    await click(button('Back to Nova', sheet()))
    expect(title()).toBe('Nova')
    expect(sheet().querySelector('[data-also-liked]')).not.toBeNull()
    await click(sheet().querySelector<HTMLButtonElement>('[data-also-liked]')!)
    await click(button('Close', sheet()))
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    expect(title()).toBe('Nova')
  })

  it('shows a loading state, a retry on failure, and an empty state after retry', async () => {
    const first = deferredResponse()
    mockBrowseOnce(first.promise)
    answer = response()
    const page = render()
    expect(page.text()).toContain('Loading Discover')
    const skeleton = page.getComponent(DiscoverCard)
    expect(skeleton.props('shape')).toBe('row')
    expect(skeleton.get('[data-discover-skeleton-slot]').classes()).toContain('aspect-[5/6]')
    first.resolve(refused())
    await flushPromises()
    expect(page.text()).toContain('Discover could not be loaded.')
    await click(button('Retry'))
    expect(page.text()).toContain('No books to show yet')
    expect(reads()).toHaveLength(2)
  })

  it('links only metadata managers to the provider setting and keeps restricted works read-only', async () => {
    user.value = { id: 1, permissions: [Permission.ManageMetadataConfig, Permission.BookRequestAccess] }
    answer = response([award], { personal: 'source_off' })
    const page = render()
    await flushPromises()
    expect(
      page
        .findAllComponents(RouterLinkStub)
        .find((link) => link.text() === 'Open Metadata Providers')
        ?.props('to'),
    ).toEqual({ name: 'settings-metadata-providers' })
    unmount()
    answer = response([shelf('personal', [pick('Owned', { ebook: { ...absent, ownedBookId: 33 } })])], { restricted: true })
    const restricted = render()
    await flushPromises()
    expect(restricted.text()).toContain('Discover is limited by your content filters')
    expect(restricted.findComponent(RouterLinkStub).props('to')).toEqual({ name: 'book-detail', params: { bookId: 33 } })
    expect(restricted.find('[aria-label^="Request"]').exists()).toBe(false)
  })

  it('polls building only while visible, caps attempts, and resumes on a new visit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    const visibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    try {
      visibility('hidden')
      answer = response([award], { personal: 'building' })
      const page = render()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(reads()).toHaveLength(1)
      visibility('visible')
      await nextTick()
      await vi.advanceTimersByTimeAsync(240_000)
      expect(reads()).toHaveLength(13)
      unmount()
      answer = response([picks, award])
      const revisited = render()
      expect(revisited.text()).toContain('Your picks are being prepared')
      await flushPromises()
      expect(revisited.text()).toContain('For you')
      expect(revisited.text()).not.toContain('Your picks are being prepared')
      expect(page.exists()).toBe(false)
    } finally {
      if (previous) Object.defineProperty(document, 'visibilityState', previous)
      else Reflect.deleteProperty(document, 'visibilityState')
    }
  })

  it('skips unknown rows, reserves cover shape, applies lazy loading and falls back safely', async () => {
    answer = response([
      shelf('unknown', [pick('Future')], 'future' as never),
      shelf('personal', [nova, pick('HTTP', { coverUrl: 'http://images.example.test/evil' })]),
      award,
    ])
    const page = render(allLists)
    await flushPromises()
    expect(page.text()).not.toContain('Future')
    expect(page.findAll('img').map((img) => img.attributes('loading'))).toEqual(['lazy'])
    expect(page.get('img').attributes('referrerpolicy')).toBe('no-referrer')
    expect(page.get('img').element.closest('[data-discover-cover-slot]')?.className).toContain('aspect-[5/6]')
    expect(page.findAll('[data-testid="generated-cover"]')).toHaveLength(0)
    await page.get('img').trigger('error')
    expect(page.findAll('[data-testid="generated-cover"]')).toHaveLength(1)
  })

  it('uses cached rows immediately, updating annotations and saving fresh order for the next visit', async () => {
    render()
    await flushPromises()
    unmount()
    const next = deferredResponse()
    mockBrowseOnce(next.promise)
    const cached = render()
    expect(cached.text()).toContain('Nova')
    const owned = { ...nova, read: true, ebook: { ...absent, ownedBookId: 23 } }
    const requested = pick('Emma', {
      ebook: { ...absent, requestId: 24, requestStatus: 'pending' },
      audiobook: { ...absent, requestId: 25, requestStatus: 'pending' },
    })
    answer = response([{ ...shelf('personal', [pick('Fresh'), requested, owned]), sources: ['audible'] }])
    next.resolve(Response.json(browseAnswer(answer)))
    await flushPromises()
    expect(cached.text()).not.toContain('Fresh')
    expect(cached.find('[data-discover-shelf="personal"] h2 [id]').exists()).toBe(false)
    expect(cached.find('[aria-label="Details for Nova, read"]').exists()).toBe(true)
    expect(cached.get('[data-discover-shelf="personal"]').text()).toContain('Requested')
    expect(cached.findAllComponents(RouterLinkStub).map((link) => link.props('to'))).toContainEqual({ name: 'book-detail', params: { bookId: 23 } })
    expect(
      cached
        .findAll('article')
        .slice(0, 2)
        .map((card) => card.find('p').text()),
    ).toEqual(['Nova', 'Emma'])
    unmount()
    const updated = render()
    expect(updated.findAll('article').map((card) => card.find('p').text())).toEqual(['Fresh', 'Emma', 'Nova'])
    // The line under the heading already names Audible, so no Audible tag beside it.
    expect(updated.find('h2 [id]').exists()).toBe(false)
    await flushPromises()
  })

  it('keeps the cached answer on a failed quiet refresh', async () => {
    render()
    await flushPromises()
    unmount()
    mocks.api.mockRejectedValueOnce(new Error('offline'))
    const cached = render()
    await flushPromises()
    expect(cached.text()).toContain('Nova')
    expect(cached.text()).not.toContain('Discover could not be loaded')
    expect(mocks.error).not.toHaveBeenCalled()
  })

  it('drops old responses on user change and forgets the cache on sign-out', async () => {
    const old = deferredResponse()
    mockBrowseOnce(old.promise)
    answer = response([shelf('personal', [pick('Other user')])])
    const page = render()
    user.value = { id: 2, permissions: [] }
    await flushPromises()
    old.resolve(Response.json(browseAnswer(response([picks]))))
    await flushPromises()
    expect(page.text()).toContain('Other user')
    expect(page.text()).not.toContain('Nova')
    unmount()
    user.value = null
    user.value = { id: 2, permissions: [] }
    const visited = render()
    expect(visited.text()).not.toContain('Other user')
    await flushPromises()
  })

  it.each([{ permissions: [] }, { permissions: [Permission.BookRequestAccess], settings: { showBookRequests: false } }])(
    'hides all request controls when permission or preference disables them',
    async (account) => {
      user.value = { id: 1, ...account }
      const page = render()
      await flushPromises()
      expect(page.find('[aria-label^="Request"]').exists()).toBe(false)
      await click(button('Details for Nova'))
      expect(sheet().querySelector('[aria-label^="Request"]')).toBeNull()
      expect(writes()).toHaveLength(0)
    },
  )

  it('offers Save, Not interested and More like this in the details footer when the reader cannot request the book', async () => {
    user.value = { id: 1, permissions: [] }
    const page = render(allLists)
    await flushPromises()
    await click(button('Details for Nova, award winner', page.get('[data-discover-shelf="award:hugo"]').element))
    const actions = [...(sheet().querySelector('footer')?.querySelectorAll('button') ?? [])]
    expect(actions.map((action) => action.getAttribute('aria-label'))).toEqual(['Save Nova', 'Not interested in Nova', 'More books like Nova'])
    expect(actions[2].getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the details footer when the reader can request the book', async () => {
    const page = render(allLists)
    await flushPromises()
    await click(button('Details for Nova, award winner', page.get('[data-discover-shelf="award:hugo"]').element))
    expect(sheet().querySelector('footer [aria-label^="Request"]')).not.toBeNull()
  })
})

describe('Discover requests', () => {
  it('sends one linked request on a double press and updates every appearance, using the book language', async () => {
    const sending = deferredResponse()
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) => (path === requestPath ? sending.promise : original(path, init)))
    const page = render()
    await flushPromises()
    const request = button('Request Nova, ebook and audiobook')
    request.click()
    request.click()
    await flushPromises()
    expect(writes()).toHaveLength(1)
    const payload = JSON.parse(writes()[0]![1]!.body as string)
    expect(payload).toMatchObject({
      title: 'Nova',
      authors: ['Samuel Delany'],
      language: 'en',
      ebook: { targetLibraryId: null, targetFolderId: null },
      audiobook: { targetLibraryId: null, targetFolderId: null },
    })
    sending.resolve(submitted())
    await flushPromises()
    expect(page.findAll('article').filter((card) => card.text().includes('Requested'))).toHaveLength(2)
    expect(summaryCalls()).toHaveLength(1)
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith('Nova requested')
  })

  it('shows the reason for a server refusal and allows a retry', async () => {
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) => (path === requestPath ? Promise.resolve(refused()) : original(path, init)))
    render()
    await flushPromises()
    await click(button('Request Nova, ebook and audiobook'))
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Destination is unavailable')
    expect(button('Request Nova, ebook and audiobook').disabled).toBe(false)
  })

  it('requests and dismisses the personal daily pick through the normal actions', async () => {
    answer = response([picks], { today: { item: nova, sectionId: 'personal', day: '2026-12-26' } })
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) =>
      path.endsWith('/dismissals') ? Promise.resolve(Response.json({ workKey: nova.workKey })) : original(path, init),
    )
    const page = render()
    await flushPromises()
    const hero = page.get('[data-discover-today]')
    await click(button('Request Nova, ebook and audiobook', hero.element))
    expect(writes()).toHaveLength(1)
    expect(hero.text()).toContain('Requested')
    await click(button('Not interested in Nova', hero.element))
    expect(dismissals()).toHaveLength(1)
    expect(page.find('[data-discover-today]').exists()).toBe(false)
  })

  it('offers the remaining format when the other is in progress', async () => {
    answer = response([shelf('personal', [{ ...nova, ebook: { ...absent, requestId: 12, requestStatus: 'pending' } }])])
    render()
    await flushPromises()
    await click(button('Details for Nova'))
    expect(sheet().textContent).not.toContain('Requested')
    await click(button('Request Nova, audiobook', sheet()))
    expect(writes()).toHaveLength(1)
    expect(sheet().textContent?.match(/Requested/g)).toHaveLength(1)
    expect(sheet().querySelector('[aria-label="Request Nova, audiobook"]')).toBeNull()
  })
})

describe('Discover dismissals', () => {
  it('offers Not interested on every book, including ones the reader has or asked for', async () => {
    answer = response([
      shelf('personal', [nova, pick('Owned', { ebook: { ...absent, ownedBookId: 1 } }), pick('Asked', { audiobook: { ...absent, requestId: 2 } })]),
      award,
    ])
    render()
    await flushPromises()
    for (const title of ['Owned', 'Asked']) {
      await click(button(`Details for ${title}`))
      expect(button(`Not interested in ${title}`, sheet())).toBeDefined()
      await click(button('Close', sheet()))
    }
    await click(button('Details for Nova'))
    expect(button('Not interested in Nova', sheet())).toBeDefined()
  })

  it('hides a dismissed series only for books that share an author, as the server does', async () => {
    const sequel = pick('Sequel', { seriesName: 'Cradle Saga', authors: ['samuel delany'] })
    const namesake = pick('Namesake', { seriesName: 'The Cradle Series', authors: ['Someone Else'] })
    answer = response([picks, shelf('lane', [sequel, namesake], 'genre')])
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (path, init) => {
      if (path === '/api/v1/recommendations/dismissals') return Response.json({ workKey: key })
      return original(path, init)
    })
    const page = render()
    await flushPromises()
    await click(button('Details for Nova'))
    await click(button('Not interested in Nova', sheet()))
    await flushPromises()
    expect(page.find('[data-discover-shelf="lane"] [data-discover-work="Sequel"]').exists()).toBe(false)
    expect(page.find('[data-discover-shelf="lane"] [data-discover-work="Namesake"]').exists()).toBe(true)
  })

  it('hides all matching series books from an award row immediately', async () => {
    const sequel = pick('Award sequel', { authors: nova.authors, seriesName: nova.seriesName })
    const other = pick('Unrelated winner')
    answer = response([shelf('award:hugo', [{ ...nova, reason: { kind: 'award', result: 'winner' } }, sequel, other], 'award')])
    const write = deferredResponse()
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) => (path.endsWith('/dismissals') ? write.promise : original(path, init)))
    const page = render({ view: 'lists' })
    await flushPromises()
    await click(button('Details for Nova, award winner'))
    await click(button('Not interested in Nova', sheet()))
    expect(page.find('[data-discover-work="Award sequel"]').exists()).toBe(false)
    expect(page.find('[data-discover-work="Unrelated winner"]').exists()).toBe(true)
    write.resolve(Response.json({ workKey: key }))
    await flushPromises()
  })

  it('restores the work with a message when the server refuses a dismissal', async () => {
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) => (path === '/api/v1/recommendations/dismissals' ? Promise.resolve(refused()) : original(path, init)))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova'))
    await click(button('Not interested in Nova', sheet()))
    expect(page.findAll('[aria-label="Details for Nova"]')).toHaveLength(2)
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('The book could not be removed from your picks.')
    await click(button('Details for Emma'))
    await click(button('Not interested in Emma', sheet()))
    expect(JSON.parse(dismissals()[1]![1]!.body as string)).toEqual({ title: 'Emma', authors: [] })
  })
})

describe('Discover recommendations', () => {
  const listReason = { kind: 'list', listTitle: 'NPR Books We Love 2026', otherListCount: 2 } as const

  it('shows the first three signals in order and keeps older details working', async () => {
    answer = response([
      shelf('personal', [
        pick('New', {
          signals: [
            { kind: 'seeds', seedTitle: 'Cradle', otherSeedCount: 2 },
            { kind: 'list', listTitle: 'NPR Books We Love 2026', year: 2026, result: null, otherListCount: 0 },
            { kind: 'rating', source: 'audible', average: 4.72, count: 31000 },
            { kind: 'genre', lane: 'fantasy' },
          ],
        }),
        pick('Genre', { reason: { ...listReason, otherListCount: 0 }, signals: [{ kind: 'genre', lane: 'litrpg' }] }),
        pick('Old'),
        pick('Empty', { signals: [] }),
      ]),
    ])
    render()
    await flushPromises()
    await click(button('Details for New'))
    expect(sheet().querySelector('h3')?.textContent).toBe('Why this pick')
    expect([...sheet().querySelectorAll('li')].map((line) => line.textContent)).toEqual([
      'Like Cradle and 2 others',
      'NPR Books We Love 2026',
      'Fits your fantasy reading',
    ])
    expect(sheet().textContent).not.toContain('on Audible')
    await click(button('Close', sheet()))
    await click(button('Details for Genre'))
    expect(sheet().textContent).toContain('Fits your LitRPG reading')
    // Why this pick does not name the list, so the line under the author still does.
    expect(sheet().textContent).toContain('NPR Books We Love 2026')
    expect(sheet().textContent).not.toContain('other list')
    for (const title of ['Old', 'Empty']) {
      await click(button('Close', sheet()))
      await click(button('Details for ' + title))
      expect(sheet().textContent).not.toContain('Why this pick')
    }
  })

  it('credits Goodreads on its own signal and keeps the Audible wording', async () => {
    const goodreadsSignal = { kind: 'seeds', source: 'goodreads', seedTitle: 'Dune', otherSeedCount: 0 } as const
    const audibleSignal = { kind: 'seeds', seedTitle: 'Cradle', otherSeedCount: 0 } as const
    answer = response([{ ...picks, sources: ['audible', 'goodreads'], items: [pick('New', { signals: [goodreadsSignal, audibleSignal] })] }])
    render()
    await flushPromises()
    await click(button('Details for New'))
    expect(sheet().querySelector('h3')?.textContent).toBe('Why this pick')
    expect([...sheet().querySelectorAll('li')].map((line) => line.textContent)).toEqual(['Goodreads readers of Dune also enjoyed it', 'Like Cradle'])
  })
})

describe('Discover rating strip', () => {
  const rateNext = ['Dune', 'Cradle', 'Emma', 'Nova'].map((title, index) => ({ title, bookId: index + 10, authors: [] }))
  const ratingPath = '/api/v1/books/10/personal-rating'
  const skipPath = '/api/v1/recommendations/rate-skips'

  it('loads with the shelves, shows up to three books with labelled half-star choices, and keeps them after a quiet refresh', async () => {
    const request = deferredResponse()
    mockBrowseOnce(request.promise)
    const page = render()
    expect(page.text()).toContain('Loading Discover')
    expect(page.findAll('section')).toHaveLength(0)
    request.resolve(Response.json(browseAnswer(response([picks], { rateNext }))))
    await flushPromises()
    const strip = page.findAll('section').at(-1)!
    expect(strip.text()).toContain('Rate what you finished')
    expect(page.findAll('section')[0]?.attributes('data-discover-shelf')).toBe('personal')
    expect(strip.findAll('li')).toHaveLength(3)
    expect(strip.find('img').attributes('src')).toBe('/api/v1/books/10/thumbnail')
    const stars = strip.get('[role="group"][aria-label="Rate Dune"]').findAll('button')
    expect(stars.map((star) => star.attributes('aria-label'))).toEqual(PERSONAL_RATING_VALUES.map((rating) => `Rate ${rating} out of 5`))
    const refresh = deferredResponse()
    mockBrowseOnce(refresh.promise)
    unmount()
    const cached = render()
    expect(cached.findAll('section').at(-1)?.text()).toContain('Cradle')
    refresh.resolve(Response.json(browseAnswer(response([picks], { rateNext: [rateNext[3]!] }))))
    await flushPromises()
    expect(cached.findAll('section').at(-1)?.text()).toContain('Cradle')
    expect(cached.findAll('section').at(-1)?.text()).not.toContain('Nova')
    unmount()
    const updated = render()
    expect(updated.findAll('section').at(-1)?.text()).toContain('Nova')
    await flushPromises()
  })

  it('moves keyboard focus by half a star without submitting', async () => {
    answer = response([picks], { rateNext: [rateNext[0]!] })
    const page = render()
    await flushPromises()
    const one = page.get<HTMLButtonElement>('button[data-rating="1"][tabindex="0"]')
    const oneAndAHalf = page.get<HTMLButtonElement>('button[data-rating="1.5"]')

    one.element.focus()
    await one.trigger('keydown', { key: 'ArrowRight' })
    expect(document.activeElement).toBe(oneAndAHalf.element)
    await oneAndAHalf.trigger('keydown', { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(one.element)
    expect(reads()).toHaveLength(1)
    expect(mocks.api.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0)
  })

  it.each([
    { label: 'Rate 3.5 out of 5', path: ratingPath, method: 'PATCH', body: { rating: 3.5 }, error: 'Could not update the rating' },
    { label: 'Skip rating Dune', path: skipPath, method: 'POST', body: { bookId: 10 }, error: 'The book could not be skipped.' },
  ])('optimistically handles $label, restores it on failure and removes the empty strip on retry', async ({ label, path, method, body, error }) => {
    answer = response([picks], { rateNext: [rateNext[0]!] })
    const write = deferredResponse()
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((url, init) => (url === path ? write.promise : original(url, init)))
    const page = render()
    await flushPromises()
    const control = button(label)
    control.click()
    control.click()
    await nextTick()
    expect(page.text()).not.toContain('Rate what you finished')
    expect(mocks.api.mock.calls.filter(([url]) => url === path)).toEqual([[path, expect.objectContaining({ method, body: JSON.stringify(body) })]])
    write.resolve(refused())
    await flushPromises()
    expect(button(label)).toBeDefined()
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(error)
    mocks.api.mockImplementation((url, init) =>
      url === path ? Promise.resolve(method === 'PATCH' ? Response.json({}) : new Response(null, { status: 204 })) : original(url, init),
    )
    await click(button(label))
    expect(page.text()).not.toContain('Rate what you finished')
    unmount()
    const cached = render()
    await flushPromises()
    expect(cached.text()).not.toContain('Rate what you finished')
  })

  it('omits rating controls without rate candidates', async () => {
    const page = render()
    await flushPromises()
    expect(page.text()).not.toContain('Rate what you finished')
    expect(reads()).toHaveLength(1)
  })
})

describe('Discover browse interaction', () => {
  it('shows a recovery action when all sources are off', async () => {
    browseOverrides = {
      pinned: [],
      headers: [],
      settings: { ...defaultBrowseSettings, sourcesOff: [...offered.sources], awardsOff: ['hugo'] },
    }
    const page = render()
    await flushPromises()
    expect(page.text()).toContain('All Discover sources are hidden.')
    await click(button('Show all sources'))
    expect(
      JSON.parse(String(mocks.api.mock.calls.find(([path, init]) => path === '/api/v1/recommendations/settings' && init?.body)?.[1]?.body)),
    ).toEqual(defaultBrowseSettings)
  })

  it('names an empty search and clears it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    browseOverrides = { pinned: [], headers: [] }
    const page = render()
    await flushPromises()
    await page.get('input[type="search"]').setValue('missing book')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(page.text()).toContain('No books match “missing book”.')
    await click(button('Clear search'))
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(page.text()).not.toContain('No books match')
  })

  it('shows Retry after a failed initial load', async () => {
    mockBrowseOnce(Promise.resolve(refused()))
    const page = render()
    await flushPromises()
    expect(page.text()).toContain('Discover could not be loaded.')
    expect(mocks.error).not.toHaveBeenCalled()

    await click(button('Retry'))
    expect(page.text()).toContain('Nova')
  })

  it('shows no subtitle and no log of what Discover learned', async () => {
    answer = response([picks], { learned: [{ kind: 'finished', title: 'The Left Hand of Darkness' }] })
    const page = render()
    await flushPromises()
    expect(page.text()).not.toContain('The Left Hand of Darkness')
  })

  it('shows failed settings saves in a toast', async () => {
    browseOverrides = { pinned: [], headers: [], settings: { ...defaultBrowseSettings, sourcesOff: [...offered.sources] } }
    render()
    await flushPromises()
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((path, init) => (path === '/api/v1/recommendations/settings' ? Promise.resolve(refused()) : original(path, init)))
    await click(button('Show all sources'))
    expect(mocks.error).toHaveBeenCalledWith('Could not save your Discover settings')
  })
})

describe('Discover reader state', () => {
  const path = '/api/v1/recommendations'
  const savedAt = new Date().toISOString()
  async function openHidden(label: string) {
    const trigger = button('More Discover options')
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent?.trim() === label)
    expect(item).toBeDefined()
    item!.click()
    await flushPromises()
    return sheet()
  }

  it('shows an empty state for an empty Saved page', async () => {
    const original = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (url, init) =>
      url === `${path}/saved?books=1&page=1` ? Response.json({ books: [], lists: [], page: 1, pageCount: 1 }) : original(url, init),
    )
    const page = render({ view: 'saved' })
    await flushPromises()
    expect(page.text()).toContain('You haven’t saved any books or lists yet.')
  })

  it('saves with the book DTO, then rolls back an unsuccessful unsave using the returned work key', async () => {
    const original = mocks.api.getMockImplementation()!
    const save = deferredResponse()
    const unsave = deferredResponse()
    mocks.api.mockImplementation((url, init) => {
      if (url === `${path}/saved/books`) return save.promise
      if (url === `${path}/saved/books/${key}`) return unsave.promise
      return original(url, init)
    })
    const book = { ...nova, audibleId: 'B000000001' }
    answer = response([shelf('personal', [book])])
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const panel = sheet()
    await click(button('Save Nova', panel))
    expect(button('Unsave Nova', panel).disabled).toBe(true)
    expect(mocks.api).toHaveBeenCalledWith(`${path}/saved/books`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: nova.title,
        authors: nova.authors,
        seriesName: nova.seriesName,
        coverUrl: nova.coverUrl,
        audibleId: book.audibleId,
        seriesIndex: nova.seriesIndex,
      }),
    })
    save.resolve(Response.json({ workKey: key }))
    await flushPromises()
    await click(button('Unsave Nova', panel))
    expect(button('Save Nova', panel).getAttribute('aria-pressed')).toBe('false')
    expect(mocks.api).toHaveBeenCalledWith(`${path}/saved/books/${key}`, { method: 'DELETE' })

    unsave.resolve(new Response(null, { status: 500 }))
    await flushPromises()
    expect(button('Unsave Nova', panel).getAttribute('aria-pressed')).toBe('true')
    expect(mocks.error).toHaveBeenCalledWith("Couldn't update your saved items.")
  })

  it('pages hidden books, unhides an upstream work hash and refreshes the loaded browse and Latest feeds', async () => {
    const original = mocks.api.getMockImplementation()!
    const hash = 'a'.repeat(64)
    let hidden = true
    mocks.api.mockImplementation(async (url, init) => {
      if (url === `${path}/dismissals?page=1`) {
        return Response.json({ books: [{ ...nova, workKey: key, hiddenAt: savedAt }], page: 1, pageCount: 2 })
      }
      if (url === `${path}/dismissals?page=2`) {
        const other = { title: 'Hidden sequel', authors: ['Samuel Delany'], workKey: hash, coverUrl: nova.coverUrl, hiddenAt: savedAt }
        return Response.json({ books: hidden ? [other] : [], page: 2, pageCount: 2 })
      }
      if (url === `${path}/dismissals/${hash}` && init?.method === 'DELETE') {
        hidden = false
        return new Response(null, { status: 204 })
      }
      return original(url, init)
    })
    render({ view: 'lists', pick: 'all' })
    await flushPromises()
    const panel = await openHidden('Hidden books')
    expect(panel.textContent).toContain('Samuel Delany')
    expect(panel.querySelector('time')?.dateTime).toBe(savedAt)
    expect(panel.querySelector('img')?.getAttribute('src')).toBe(nova.coverUrl)
    await click(button('Go to page 2', panel))
    expect(mocks.api).toHaveBeenCalledWith(`${path}/dismissals?page=2`)

    const before = reads().length
    await click(button('Unhide Hidden sequel', panel))
    expect(mocks.api).toHaveBeenCalledWith(`${path}/dismissals/${hash}`, { method: 'DELETE' })
    expect(panel.textContent).not.toContain('Hidden sequel')
    expect(reads()).toHaveLength(before + 1)
    expect(mocks.api.mock.calls.filter(([url]) => url === `${path}/latest?books=1`)).toHaveLength(2)
  })

  it('unmutes a series and encodes its kind and name in the query', async () => {
    const original = mocks.api.getMockImplementation()!
    let muted = true
    const name = 'Space & Time'
    const unmute = `${path}/mutes?kind=series&name=Space+%26+Time`
    mocks.api.mockImplementation(async (url, init) => {
      if (url === `${path}/mutes`) return Response.json(muted ? [{ kind: 'series', name }] : [])
      if (url === unmute && init?.method === 'DELETE') {
        muted = false
        return new Response(null, { status: 204 })
      }
      return original(url, init)
    })
    render()
    await flushPromises()
    const panel = await openHidden('Hidden authors and series')
    await click(button('Unmute Space & Time', panel))
    expect(mocks.api).toHaveBeenCalledWith(unmute, { method: 'DELETE' })
    expect(panel.textContent).toContain('You haven’t hidden any authors or series.')
  })

  it('renders the server’s Coming soon title, the release subtitle and release dates', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z'), toFake: ['Date'] })
    answer = response([
      {
        ...shelf(
          'coming_soon',
          [pick('past', { releaseDate: '2000-01-02' }), pick('future', { releaseDate: '2099-03-04' })],
          'coming_soon',
          'Upcoming from your authors',
        ),
        sources: ['audible'],
      },
    ])
    const page = render()
    await flushPromises()
    const releases = page.get('[data-discover-shelf="coming_soon"]')
    expect(releases.get('h2').text()).toContain('Upcoming from your authors')
    expect(releases.text()).toContain('New and recent audiobooks from authors you love')
    expect(releases.text()).toContain('Released Jan 2, 2000')
    expect(releases.text()).toContain('Out Mar 4, 2099')
  })
  it('hands the toolbar the page scroller so the title row can fold', async () => {
    const page = render()
    await flushPromises()
    expect(page.findComponent(DiscoverBrowseBar).props('scrollContainer')).toBe(page.get('[data-discover-scroll]').element)
  })
})
