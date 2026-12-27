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
  type DiscoverReaderReview,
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
})

describe('Discover page', () => {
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

  it('shows a critic-only block with HTTPS Guardian links and stars when supplied', async () => {
    const unrated = { ...guardianReview, title: 'Another take on Nova', url: `${guardianReview.url}-another`, stars: null }
    mockOpinions(async () =>
      Response.json({
        ...noOpinions,
        critics: [
          ...['http://www.theguardian.com/example', 'https://www.theguardian.com.example.test/', 'https://www.theguardian.com:444/example'].map(
            (url) => ({ ...guardianReview, url }),
          ),
          guardianReview,
          unrated,
        ],
      }),
    )
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const links = [...sheet().querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')]
    expect(links.map((link) => link.href)).toEqual([guardianReview.url, unrated.url])
    expect(links.every((link) => link.rel === 'noopener noreferrer' && link.textContent?.includes('The Guardian'))).toBe(true)
    expect(links[0]?.querySelectorAll('svg')).toHaveLength(6)
    expect(links[1]?.querySelectorAll('svg')).toHaveLength(1)
  })

  async function openOpinions(reply: DiscoverOpinionsResponse) {
    mockOpinions(async () => Response.json(reply))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    return { toggle, panel: () => document.getElementById(toggle.getAttribute('aria-controls')!)! }
  }

  const nprReview: DiscoverCriticReview = {
    source: 'npr',
    title: 'NPR Books We Love 2021',
    url: 'https://apps.npr.org/best-books/#year=2021&book=1',
    byline: 'Jane Doe',
    excerpt: 'A funny, big-hearted space story.',
    stars: null,
    publishedAt: '2021-12-01T00:00:00.000Z',
  }
  const longBody = 'A long listener review. '.repeat(20)
  const readerReviews: DiscoverReaderReview[] = [
    {
      source: 'audible',
      kind: 'helpful',
      title: 'Best in years',
      body: longBody,
      rating: 5,
      story: 4,
      performance: 5,
      submittedAt: '2021-05-10T12:00:00.000Z',
    },
    {
      source: 'audible',
      kind: 'critical',
      title: 'Thin characters',
      body: 'Short and sharp.',
      rating: 2,
      story: null,
      performance: null,
      submittedAt: '2022-08-10T12:00:00.000Z',
    },
  ]

  it('shows Guardian and NPR critic cards with excerpt, byline, month or year only, and the right link text', async () => {
    const guardian = { ...guardianReview, excerpt: 'An exuberant survival story.', publishedAt: '2021-06-10T12:00:00.000Z', byline: null }
    const { panel } = await openOpinions({ ...noOpinions, critics: [guardian, nprReview] })
    const [guardianCard, nprCard] = [...panel().querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')]
    expect(guardianCard?.textContent).toContain('The Guardian')
    expect(guardianCard?.textContent).toContain('June 2021')
    expect(guardianCard?.textContent).toContain('An exuberant survival story.')
    expect(guardianCard?.textContent).toContain('Read the review')
    expect(guardianCard?.textContent).not.toContain('by ')
    expect(nprCard?.href).toBe(nprReview.url)
    expect(nprCard?.textContent).toContain('NPR Books We Love')
    expect(nprCard?.textContent).toContain('2021')
    expect(nprCard?.textContent).not.toContain('December')
    expect(nprCard?.textContent).toContain('A funny, big-hearted space story.')
    expect(nprCard?.textContent).toContain('by Jane Doe')
    expect(nprCard?.textContent).toContain('Read the review')
    expect(nprCard?.querySelector('p, .line-clamp-3')).not.toBeNull()
    expect(panel().textContent).toContain('Critics')
  })

  it('rejects an NPR link that is not on apps.npr.org', async () => {
    const { panel } = await openOpinions({ ...noOpinions, critics: [{ ...nprReview, url: 'https://evil.example/best-books' }, guardianReview] })
    expect([...panel().querySelectorAll<HTMLAnchorElement>('a')].map((link) => link.href)).toEqual([guardianReview.url])
  })

  it('shows reader reviews with More and Less, meta lines, a critical tone and the Audible link', async () => {
    const { panel } = await openOpinions({ ...noOpinions, audible: audibleRatings, reviews: readerReviews })
    expect(panel().textContent).toContain('Listeners on Audible')
    const cards = [...panel().querySelectorAll('article')]
    expect(cards).toHaveLength(2)
    expect(cards[0]?.textContent).not.toContain('Most helpful')
    expect(cards[0]?.textContent).toContain('Best in years')
    expect(cards[0]?.textContent).toContain('Story 4 · Narration 5 · May 2021')
    expect(cards[1]?.textContent).toContain('Most critical')
    expect(cards[1]?.textContent).toContain('Aug 2022')
    expect(cards[1]?.textContent).not.toContain('Story')
    expect(cards[1]?.textContent).not.toContain('Narration')
    expect(cards[1]?.querySelector('.text-warning')?.textContent).toBe('Most critical')
    expect(cards[0]?.querySelector('.text-warning')).toBeNull()
    const body = cards[0]!.querySelector('p')!
    const more = button('More', cards[0] as HTMLElement)
    expect(body.classList.contains('line-clamp-4')).toBe(true)
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await click(more)
    expect(body.classList.contains('line-clamp-4')).toBe(false)
    expect(more.textContent?.trim()).toBe('Less')
    await click(more)
    expect(body.classList.contains('line-clamp-4')).toBe(true)
    expect([...cards[1]!.querySelectorAll('button')]).toHaveLength(0)
    const all = [...panel().querySelectorAll<HTMLAnchorElement>('a')].find((link) => link.textContent?.includes('All reviews on Audible'))
    expect(all?.href).toBe(audibleRatings.url)
    expect(all?.target).toBe('_blank')
  })

  it('leaves out the Audible link when the rating is missing', async () => {
    const { panel } = await openOpinions({ ...noOpinions, reviews: readerReviews })
    expect(panel().textContent).toContain('Best in years')
    expect(panel().textContent).not.toContain('All reviews on Audible')
  })

  it.each([
    {
      label: 'a summary, critics and reviews',
      reply: { ...opinionsAnswer, critics: [guardianReview, nprReview], reviews: readerReviews },
      line: 'AI summary · 319K ratings · 2 critics · 2 listener reviews',
    },
    { label: 'only reviews', reply: { ...noOpinions, reviews: readerReviews }, line: '2 listener reviews' },
    { label: 'a summary and one critic', reply: opinionsAnswer, line: 'AI summary · 319K ratings · 1 critic' },
  ])('lists what is inside on the closed row for $label', async ({ reply, line }) => {
    const { toggle } = await openOpinions(reply)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe(`What readers say${line}`)
  })

  it('asks for the summary on its own once the first answer says it can be written', async () => {
    const first = deferredResponse()
    const full = deferredResponse()
    mockOpinions((path) => (path.endsWith('&summary=skip') ? first.promise : full.promise))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.textContent).toBe('What readers sayLooking for reviews…')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(opinionReads()).toHaveLength(1)
    first.resolve(Response.json({ ...opinionsAnswer, summary: null, summaryState: 'deferred' }))
    await flushPromises()
    expect(opinionReads().map(([path]) => path)).toEqual([
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany&summary=skip',
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany',
    ])
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(panel.querySelector('[role="status"]')?.textContent).toBe('Summarizing reviews…')
    full.resolve(Response.json(opinionsAnswer))
    await flushPromises()
    expect(panel.textContent).toContain(summaryPoints[0])
    expect(opinionReads()).toHaveLength(2)
  })

  it('asks for the summary once when details open and the saved answer has none, never again for the book', async () => {
    const full = deferredResponse()
    mockOpinions(async (path) =>
      path.endsWith('&summary=skip') ? Response.json({ ...opinionsAnswer, summary: null, summaryState: 'deferred' }) : full.promise,
    )
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(opinionReads().map(([path]) => path)).toEqual([
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany&summary=skip',
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany',
    ])
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(panel.querySelector('[role="status"]')?.textContent).toBe('Summarizing reviews…')
    expect(panel.textContent).toContain(guardianReview.title)
    await click(toggle)
    await click(toggle)
    expect(opinionReads()).toHaveLength(2)
    full.resolve(Response.json(opinionsAnswer))
    await flushPromises()
    expect(panel.querySelector('[role="status"]')).toBeNull()
    expect(panel.textContent).toContain(summaryPoints[0])
    expect(toggle.textContent).toBe('What readers sayAI summary · 319K ratings · 1 critic')
    await click(toggle)
    await click(toggle)
    expect(opinionReads()).toHaveLength(2)
  })

  it('asks once more without the summary flag when an earlier server refuses it', async () => {
    mockOpinions(async (path) => (path.endsWith('&summary=skip') ? new Response(null, { status: 400 }) : Response.json(opinionsAnswer)))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    expect(opinionReads().map(([path]) => path)).toEqual([
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany&summary=skip',
      '/api/v1/recommendations/opinions?title=Nova&author=Samuel+Delany',
    ])
    expect(sheet().textContent).toContain(summaryPoints[0])
    expect(opinionReads()).toHaveLength(2)
  })

  it('keeps the shown reviews when writing the summary fails and tries again on the next expand', async () => {
    let fullReads = 0
    mockOpinions(async (path) => {
      if (path.endsWith('&summary=skip')) return Response.json({ ...opinionsAnswer, summary: null, summaryState: 'deferred' })
      fullReads += 1
      return fullReads === 1 ? new Response(null, { status: 502 }) : Response.json(opinionsAnswer)
    })
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(fullReads).toBe(1)
    expect(panel.querySelector('[role="status"]')).toBeNull()
    expect(panel.textContent).toContain(guardianReview.title)
    expect(panel.textContent).not.toContain(summaryPoints[0])
    await click(toggle)
    await click(toggle)
    expect(fullReads).toBe(2)
    expect(panel.textContent).toContain(summaryPoints[0])
  })

  it('keeps the expanded block and its focus when the written answer has less to show', async () => {
    mockOpinions(async (path) =>
      path.endsWith('&summary=skip') ? Response.json({ ...noOpinions, reviews: readerReviews, summaryState: 'deferred' }) : Response.json(noOpinions),
    )
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    toggle.focus()
    await flushPromises()
    expect(opinionReads()).toHaveLength(2)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.isConnected).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('handles older answers without reviews, byline or excerpt', async () => {
    const { toggle, panel } = await openOpinions({ ...noOpinions, critics: [guardianReview] })
    expect(toggle.textContent).toBe('What readers sayAI summary'.replace('AI summary', '1 critic'))
    expect(panel().textContent).toContain(guardianReview.title)
    expect(panel().textContent).not.toContain('Listeners on Audible')
    expect(panel().querySelector('article')).toBeNull()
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
    await click(button('Details for Nova', personal))
    await click(button('Close', sheet()))
    await click(button('Details for Nova', personal))
    expect(opinionReads()).toHaveLength(1)

    await click(button('Close', sheet()))
    await click(button('Details for Emma', personal))
    expect(button('What readers say', sheet()).textContent).toBe('What readers sayNo reviews found')
    expect(opinionReads()[1]).toEqual(['/api/v1/recommendations/opinions?title=Emma&author=Jane+Austen&summary=skip'])

    await click(button('Close', sheet()))
    user.value = { id: 2, permissions: [Permission.BookRequestAccess] }
    flight.resolve(Response.json(opinionsAnswer))
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    expect(opinionReads()).toHaveLength(3)
    expect(sheet().textContent).not.toContain(guardianReview.title)
  })

  it.each(['ai_off', 'limit', 'failed'] as const)('shows critic links without an AI summary when the summary is %s', async (summaryState) => {
    mockOpinions(async () => Response.json({ ...opinionsAnswer, summaryState }))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    expect(sheet().textContent).toContain(guardianReview.title)
    expect(sheet().querySelector(`a[href="${audibleRatings.url}"]`)).toBeNull()
    expect(sheet().textContent).not.toContain(summaryPoints[0])
    expect(sheet().textContent).not.toContain('AI summary')
    expect(sheet().textContent?.includes('Summary limit reached this month')).toBe(summaryState === 'limit')
  })

  it.each([
    { audibleReviews: 1, criticReviews: 0, credit: '1 Audible review', noteTag: 'a', href: audibleRatings.url },
    { audibleReviews: 0, criticReviews: 1, credit: '1 critic review', noteTag: 'p', href: null },
  ])('keeps a summary-only block visible and credits $credit', async ({ audibleReviews, criticReviews, credit, noteTag, href }) => {
    mockOpinions(async () => Response.json({ ...opinionsAnswer, critics: [], summary: { points: summaryPoints, audibleReviews, criticReviews } }))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(panel.querySelector(noteTag)?.textContent).toBe(`AI summary of ${credit}`)
    expect(panel.querySelector('a')?.getAttribute('href') ?? null).toBe(href)
  })

  it('keeps the row when the monthly summary limit is the only content', async () => {
    mockOpinions(async () => Response.json({ ...noOpinions, summaryState: 'limit' }))
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('What readers saySummary limit reached this month')
    expect(sheet().textContent).toContain('Summary limit reached this month')
  })

  it.each([
    { label: 'no reviews', reply: noOpinions, row: 'No reviews found', header: '' },
    // The rating still leads the block and names its count: only written reviews are missing.
    {
      label: 'only an Audible rating',
      reply: { ...noOpinions, audible: audibleRatings },
      row: '319K ratings',
      header: '4.9Rated 4.9 out of 5Listeners4.9(319K ratings)',
    },
  ])('keeps the row and says what it found when loading ends with $label', async ({ reply, row, header }) => {
    const flight = deferredResponse()
    mockOpinions(() => flight.promise)
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    expect(toggle.textContent).toBe('What readers sayLooking for reviews…')
    toggle.focus()
    flight.resolve(Response.json(reply))
    await flushPromises()
    expect(button('What readers say', sheet())).toBe(toggle)
    expect(toggle.textContent).toBe(`What readers say${row}`)
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.textContent?.trim()).toBe(`${header}No reviews found`)
    expect(document.activeElement).toBe(toggle)
  })

  it.each([
    ['404', async () => new Response(null, { status: 404 }), 1],
    ['server error', async () => new Response(null, { status: 502 }), 2],
    ['network error', async () => Promise.reject(new TypeError('Failed to fetch')), 2],
  ] as const)(
    'keeps the row with "No reviews found" on %s and asks again on the next open unless the route is missing',
    async (_state, reply, reads) => {
      mockOpinions(reply)
      const page = render()
      await flushPromises()
      await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
      expect(opinionReads()).toHaveLength(1)
      const toggle = button('What readers say', sheet())
      expect(toggle.textContent).toBe('What readers sayNo reviews found')
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.textContent?.trim()).toBe('No reviews found')
      expect(sheet().textContent).toContain('A space opera.')
      await click(button('Close', sheet()))
      mockOpinions(async () => Response.json({ ...noOpinions, reviews: readerReviews }))
      await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
      expect(opinionReads()).toHaveLength(reads)
      expect(button('What readers say', sheet()).textContent).toBe(
        reads === 2 ? 'What readers say2 listener reviews' : 'What readers sayNo reviews found',
      )
    },
  )

  it('shows a loading state, a retry on failure, and an empty state after retry', async () => {
    const first = deferredResponse()
    mockBrowseOnce(first.promise)
    answer = response()
    const page = render()
    expect(page.text()).toContain('Loading Discover')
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
    expect(page.get('img').element.closest('[data-discover-cover-slot]')?.className).toMatch(/aspect-(?:square|2\/3)/)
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

describe('Discover opinions sentiment and listener filter', () => {
  const ratings = { rating: 4.6, count: 5_812, url: 'https://www.audible.com/pd/nova' }
  const readers = { positive: 86, mixed: 7, negative: 7, count: 5_812 }
  const npr: DiscoverCriticReview = {
    source: 'npr',
    title: 'NPR Books We Love 2021',
    url: 'https://apps.npr.org/best-books/#year=2021&book=1',
    stars: null,
    publishedAt: '2021-12-01T00:00:00.000Z',
  }
  const roundUp: DiscoverCriticReview = { ...guardianReview, title: 'Round-up', url: `${guardianReview.url}-round-up`, stars: null }
  const toned = [
    { ...guardianReview, tone: 'positive' as const },
    { ...npr, tone: 'positive' as const },
    { ...roundUp, tone: 'mixed' as const },
  ]
  const labelled: DiscoverOpinionsResponse = {
    ...noOpinions,
    audible: ratings,
    readers,
    critics: toned,
    criticTone: { positive: 2, mixed: 1, negative: 0 },
  }

  function listenerReviews(helpful: number, critical: number): DiscoverReaderReview[] {
    const review = (kind: 'helpful' | 'critical', index: number): DiscoverReaderReview => ({
      source: 'audible',
      kind,
      title: `${kind} ${index + 1}`,
      body: 'Short review.',
      rating: kind === 'helpful' ? 5 : 2,
      story: null,
      performance: null,
      submittedAt: '2024-01-10T12:00:00.000Z',
    })
    return [...Array.from({ length: helpful }, (_, i) => review('helpful', i)), ...Array.from({ length: critical }, (_, i) => review('critical', i))]
  }

  async function expand(reply: (path: string) => Promise<Response>) {
    mockOpinions(reply)
    const page = render()
    await flushPromises()
    await click(button('Details for Nova', page.get('[data-discover-shelf="personal"]').element))
    const toggle = button('What readers say', sheet())
    return document.getElementById(toggle.getAttribute('aria-controls')!)!
  }

  const sentiment = (panel: HTMLElement) => panel.querySelector<HTMLElement>('[role="group"][aria-label="Sentiment"]')
  const line = (panel: HTMLElement, name: string) => panel.querySelector<HTMLElement>(`[data-sentiment="${name}"]`)
  const barWidths = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')].map((part) => part.style.width)

  it('leads with the listener average and share positive, then one split bar, its legend and a line per source', async () => {
    const panel = await expand(async () => Response.json(labelled))
    const group = sentiment(panel)!
    expect(panel.firstElementChild).toBe(group)
    const score = line(panel, 'score')!
    expect(score.querySelector('.text-3xl')?.textContent).toBe('4.6')
    expect(score.querySelector('.sr-only')?.textContent).toBe('Rated 4.6 out of 5')
    // The counts sit on the Listeners and Critics lines, so the score line gives only the share.
    expect(score.textContent).toBe('4.6Rated 4.6 out of 586% positive')
    const split = line(panel, 'split')!
    expect(barWidths(split)).toEqual(['86%', '7%', '7%'])
    expect([...split.querySelectorAll('[aria-hidden="true"] > span')].map((part) => part.className)).toEqual([
      'bg-success',
      'bg-warning',
      'bg-destructive',
    ])
    expect(split.querySelector('p')?.textContent).toBe('5,000 positive · 408 mixed · 407 negative')
    const sources = line(panel, 'sources')!
    expect(sources.classList.contains('border-t')).toBe(true)
    expect(line(panel, 'listeners')?.textContent).toBe('Listeners4.6(5.8K ratings)')
    expect(line(panel, 'critics')?.textContent).toBe('Critics2 positive, 1 mixed')
  })

  it('labels each critic card with its tone on the source line', async () => {
    const panel = await expand(async () => Response.json(labelled))
    const cards = [...panel.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')].filter((link) => link.href !== ratings.url)
    const tones = cards.map((card) => card.querySelector('[data-tone]'))
    expect(tones.map((tone) => tone?.textContent)).toEqual(['Positive', 'Positive', 'Mixed'])
    expect(tones[0]?.classList.contains('text-success')).toBe(true)
    expect([...panel.querySelectorAll('h3')].map((node) => node.textContent)).toContain('Critics')
    expect(panel.textContent).not.toContain('more critic')
    expect(tones[2]?.classList.contains('text-muted-foreground')).toBe(true)
    // On the source line itself, so a tone arriving late adds no height.
    expect(tones.every((tone, index) => tone?.parentElement?.parentElement === cards[index]?.firstElementChild)).toBe(true)
    expect(cards[1]?.children).toHaveLength(3)
  })

  it('counts critics not yet labelled on their line, but not in the split', async () => {
    const panel = await expand(async () =>
      Response.json({ ...noOpinions, audible: ratings, readers: { ...readers, count: 100 }, critics: [guardianReview] }),
    )
    expect(line(panel, 'score')?.textContent).not.toContain('100 ratings')
    expect(line(panel, 'split')?.querySelector('p')?.textContent).toBe('86 positive · 7 mixed · 7 negative')
    expect(line(panel, 'critics')?.textContent).toBe('Critics1 review')
    expect(panel.querySelector('[data-tone]')).toBeNull()
  })

  it('shows the average and the source lines without a split on an older server', async () => {
    const older = await expand(async () => Response.json({ ...noOpinions, audible: ratings, critics: [guardianReview] }))
    expect(line(older, 'score')?.querySelector('.text-3xl')?.textContent).toBe('4.6')
    expect(line(older, 'split')).toBeNull()
    expect(line(older, 'listeners')?.textContent).toBe('Listeners4.6(5.8K ratings)')
    expect(line(older, 'critics')?.textContent).toBe('Critics1 review')
    expect(older.textContent).toContain(guardianReview.title)
  })

  it('leaves out the sentiment block when there are no critics, no rating and no rating shares', async () => {
    const panel = await expand(async () => Response.json({ ...noOpinions, reviews: listenerReviews(1, 0) }))
    expect(sentiment(panel)).toBeNull()
  })

  it('puts the share positive in the big spot when there is no star rating', async () => {
    const panel = await expand(async () => Response.json({ ...noOpinions, critics: toned, criticTone: { positive: 2, mixed: 1, negative: 0 } }))
    const score = line(panel, 'score')!
    expect(score.querySelector('.text-3xl')?.textContent).toBe('67%')
    // The figure is hidden from screen readers, so its stand-in reads the share out.
    expect(score.querySelector('.sr-only')?.textContent).toBe('67% positive')
    expect(score.textContent).not.toContain('3 critics')
    expect(line(panel, 'listeners')).toBeNull()
    expect(line(panel, 'critics')?.textContent).toBe('Critics2 positive, 1 mixed')
  })

  it('holds the score row and bar at their final height while critics alone are labelled', async () => {
    const full = deferredResponse()
    const panel = await expand(async (path) =>
      path.endsWith('&summary=skip')
        ? Response.json({ ...noOpinions, critics: [guardianReview, npr, roundUp], summaryState: 'deferred' })
        : full.promise,
    )
    const rows = () => [...sentiment(panel)!.children].map((row) => row.getAttribute('data-sentiment'))
    expect(rows()).toEqual(['score', 'split', 'sources'])
    const score = line(panel, 'score')!
    expect(score.hasAttribute('data-placeholder')).toBe(true)
    expect(score.getAttribute('aria-hidden')).toBe('true')
    // No figures shown: the stand-in text is invisible.
    expect(score.querySelector('.text-3xl .invisible')?.textContent).toBe('00%')
    expect(line(panel, 'split')?.querySelector('p')?.classList.contains('invisible')).toBe(true)
    expect(barWidths(line(panel, 'split')!)).toEqual([])
    expect(line(panel, 'critics')?.textContent).toBe('CriticsReading reviews…')
    full.resolve(Response.json({ ...noOpinions, critics: toned, criticTone: { positive: 2, mixed: 1, negative: 0 }, summaryState: 'nothing' }))
    await flushPromises()
    expect(rows()).toEqual(['score', 'split', 'sources'])
    expect(line(panel, 'score')?.hasAttribute('data-placeholder')).toBe(false)
    expect(line(panel, 'score')?.querySelector('.text-3xl')?.textContent).toBe('67%')
    // Same classes on the filled row as on the stand-in, so the height matches.
    expect(line(panel, 'score')?.querySelector('.text-3xl')?.classList.contains('leading-none')).toBe(true)
    expect(line(panel, 'split')?.querySelector('p')?.textContent).toBe('2 positive · 1 mixed · 0 negative')
  })

  it('names the Audible number as ratings in the closed row, agreeing with the header', async () => {
    const panel = await expand(async () =>
      Response.json({ ...labelled, readers: { ...readers, count: 143 }, critics: [toned[0]!], criticTone: { positive: 1, mixed: 0, negative: 0 } }),
    )
    expect(button('What readers say', sheet()).textContent).toBe('What readers say143 ratings · 1 critic')
    expect(line(panel, 'score')?.textContent).not.toContain('143 ratings')
    expect(line(panel, 'listeners')?.textContent).toBe('Listeners4.6(143 ratings)')
  })

  it('gives the listeners their share positive when Audible sent no average', async () => {
    const panel = await expand(async () => Response.json({ ...noOpinions, readers: { ...readers, count: 100 } }))
    expect(line(panel, 'score')?.querySelector('.text-3xl')?.textContent).toBe('86%')
    expect(line(panel, 'listeners')?.textContent).toBe('Listeners86% positive(100 ratings)')
    expect(line(panel, 'critics')).toBeNull()
  })

  it('keeps the critics line, as a review count, when the summary fails', async () => {
    const panel = await expand(async (path) =>
      path.endsWith('&summary=skip')
        ? Response.json({ ...noOpinions, readers, critics: [guardianReview, npr], summaryState: 'deferred' })
        : new Response(null, { status: 502 }),
    )
    await flushPromises()
    expect(line(panel, 'critics')?.textContent).toBe('Critics2 reviews')
  })

  it('keeps an opened listener review open when the block is closed and opened again', async () => {
    const long = { ...listenerReviews(1, 0)[0]!, body: 'A long listener review. '.repeat(20) }
    const panel = await expand(async () => Response.json({ ...noOpinions, reviews: [long] }))
    const toggle = button('What readers say', sheet())
    await click(button('More', panel.querySelector('article')!))
    await click(toggle)
    await click(toggle)
    const body = panel.querySelector('article p')!
    expect(body.classList.contains('line-clamp-4')).toBe(false)
    expect(button('Less', panel.querySelector('article')!).getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the block in place while the summary labels the critic reviews', async () => {
    const full = deferredResponse()
    const panel = await expand(async (path) =>
      path.endsWith('&summary=skip')
        ? Response.json({ ...noOpinions, audible: ratings, readers, critics: [guardianReview, npr, roundUp], summaryState: 'deferred' })
        : full.promise,
    )
    const group = sentiment(panel)!
    const row = line(panel, 'critics')!
    expect(row.textContent).toBe('CriticsReading reviews…')
    expect(line(panel, 'split')?.querySelector('p')?.textContent).toBe('4,998 positive · 407 mixed · 407 negative')
    full.resolve(Response.json({ ...labelled, summaryState: 'ready', summary: { points: summaryPoints, audibleReviews: 8, criticReviews: 3 } }))
    await flushPromises()
    expect(sentiment(panel)).toBe(group)
    expect(line(panel, 'critics')?.textContent).toBe('Critics2 positive, 1 mixed')
    expect(line(panel, 'split')?.querySelector('p')?.textContent).toBe('5,000 positive · 408 mixed · 407 negative')
  })

  it.each([
    { tone: { positive: 3, mixed: 1, negative: 0 }, lean: 'positive' },
    { tone: { positive: 1, mixed: 0, negative: 3 }, lean: 'negative' },
    { tone: { positive: 1, mixed: 2, negative: 0 }, lean: 'mixed' },
    { tone: { positive: 2, mixed: 0, negative: 2 }, lean: 'mixed' },
    { tone: { positive: 1, mixed: 1, negative: 0 }, lean: 'mixed' },
    { tone: { positive: 2, mixed: 1, negative: 1 }, lean: 'mixed' },
    { tone: { positive: 2, mixed: 0, negative: 1 }, lean: 'positive' },
    { tone: { positive: 0, mixed: 0, negative: 0 }, lean: null },
  ])('leans $lean for $tone', async ({ tone, lean }) => {
    const { criticLean } = await import('../composables/useDiscoverOpinions')
    expect(criticLean(tone)).toBe(lean)
  })

  it('lists only the tones critics gave', async () => {
    const panel = await expand(async () =>
      Response.json({
        ...labelled,
        critics: [
          { ...guardianReview, tone: 'positive' },
          { ...npr, tone: 'negative' },
        ],
        criticTone: { positive: 1, mixed: 0, negative: 1 },
      }),
    )
    expect(line(panel, 'critics')?.textContent).toBe('Critics1 positive, 1 negative')
  })

  it('filters listener reviews, shows six, then the rest, and resets when the filter changes', async () => {
    const panel = await expand(async () => Response.json({ ...noOpinions, audible: ratings, reviews: listenerReviews(10, 5) }))
    const filter = panel.querySelector<HTMLElement>('[role="group"][aria-label="Filter reviews"]')!
    const pressed = () => [...filter.querySelectorAll('button')].map((el) => `${el.textContent?.trim()}:${el.getAttribute('aria-pressed')}`)
    const titles = () => [...panel.querySelectorAll('article h4')].map((title) => title.textContent)
    const heading = () => [...panel.querySelectorAll('h3')].find((node) => node.textContent?.startsWith('Listeners'))?.textContent
    expect(pressed()).toEqual(['All:true', 'Most helpful:false', 'Most critical:false'])
    expect(titles()).toHaveLength(6)
    expect(heading()).toBe('Listeners on Audible')
    await click(button('More reviews (9)', panel))
    expect(titles()).toHaveLength(15)
    expect(heading()).toBe('Listeners on Audible')
    expect(titles().at(-1)).toBe('critical 5')
    await click(button('Fewer reviews', panel))
    expect(titles()).toHaveLength(6)
    await click(button('More reviews (9)', panel))
    await click(button('Most critical', filter))
    expect(pressed()).toEqual(['All:false', 'Most helpful:false', 'Most critical:true'])
    expect(titles()).toEqual(['critical 1', 'critical 2', 'critical 3', 'critical 4', 'critical 5'])
    expect(panel.textContent).not.toContain('Fewer reviews')
    expect(panel.textContent).not.toContain('More reviews')
    expect(heading()).toBe('Listeners on Audible')
    await click(button('Most helpful', filter))
    expect(titles()).toHaveLength(6)
    expect(titles().every((title) => title?.startsWith('helpful'))).toBe(true)
    await click(button('More reviews (4)', panel))
    expect(titles()).toHaveLength(10)
    const links = [...panel.querySelectorAll<HTMLAnchorElement>('a')]
    expect(links.at(-1)?.textContent).toContain('All reviews on Audible')
  })

  it('leaves out the filter and the more button when there is nothing to filter or add', async () => {
    const panel = await expand(async () => Response.json({ ...noOpinions, reviews: listenerReviews(3, 0) }))
    expect(panel.querySelectorAll('article')).toHaveLength(3)
    expect(panel.querySelector('[aria-label="Filter reviews"]')).toBeNull()
    expect(panel.textContent).not.toContain('More reviews')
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
})
