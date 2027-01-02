import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISCOVERY_CONFIG } from '@bookorbit/types'
import type { onBeforeRouteLeave } from 'vue-router'
import type { toast } from 'vue-sonner'

import type { listModels } from '@/features/ai/api/ai.api'

import type { fetchReviewFetching, saveReviewFetching } from '../api/review-fetching'
import DiscoveryEngineSettings from '../settings/DiscoveryEngineSettings.vue'
import { REVIEW_FETCHING_FIXTURE as SAVED } from './review-fetching.fixture'

const mocks = vi.hoisted(() => ({ load: vi.fn<typeof fetchReviewFetching>(), save: vi.fn<typeof saveReviewFetching>(), allowed: true }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => mocks.allowed }),
}))
vi.mock('@/lib/api', () => ({
  api: async (path: string) => (path.endsWith('/discover/config') ? Response.json(DEFAULT_DISCOVERY_CONFIG) : new Response(null, { status: 404 })),
  NetworkError: class NetworkError extends Error {},
}))
vi.mock('../api/review-fetching', () => ({ fetchReviewFetching: mocks.load, saveReviewFetching: mocks.save }))
vi.mock('../api/critic-sites', () => ({ fetchCriticSettings: async () => ({ kirkus: false, bookmarks: false, offReason: {}, searchReady: true }) }))
vi.mock('../api/tastes', () => ({
  fetchTasteRanking: async () => ({ enabled: false, connectionId: null, model: null }),
  fetchTasteRankingModels: async () => ({ suggested: null, connections: [] }),
}))
vi.mock('../api/web-lists', () => ({
  LOCAL_AI_JOBS: ['reviews', 'lists', 'threads', 'feel'],
  fetchWebListsSettings: async () => ({
    enabled: true,
    searchUrl: null,
    modelUrl: null,
    model: '',
    localJobs: [],
    localTimeoutSeconds: 60,
    collider: false,
  }),
  fetchWebListsStatus: async () => ({ running: false, nextRunAt: null, last: null }),
  saveWebListsSettings: async (settings: object) => settings,
  runWebLists: async () => ({ started: true }),
}))
vi.mock('@/features/ai/api/ai.api', () => ({
  getSettings: async () => ({
    slots: { fast: { connectionId: 7, model: 'test-fast' } },
    features: [{ id: 'discover-opinions', settings: { enabled: true } }],
  }),
  listConnections: async () => [],
  listModels: vi.fn<typeof listModels>(),
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<typeof toast.error>(), success: vi.fn<typeof toast.success>() } }))
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), onBeforeRouteLeave: vi.fn<typeof onBeforeRouteLeave>() }))

async function open() {
  const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  const input = (name: string) => wrapper.get<HTMLInputElement>(`#discover-review-${name}`)
  const save = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  return { wrapper, input, save }
}

describe('Reader review settings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.allowed = true
    mocks.load.mockResolvedValue(SAVED)
    mocks.save.mockImplementation(async (change) => ({
      ...SAVED,
      settings: { ...SAVED.settings, ...change },
      goodreads: { ...SAVED.goodreads, on: change.goodreadsReviews ?? SAVED.goodreads.on },
    }))
  })

  it('shows recent Reddit lookup failures, in the warning style only above 50', async () => {
    const line = async (count?: number) => {
      const failures = count === undefined ? undefined : { count, reason: 'timeout' as const, at: '2026-12-30T10:00:00.000Z' }
      mocks.load.mockResolvedValue({ ...SAVED, reddit: { ...SAVED.reddit, failures } })
      return (await open()).wrapper.find('[data-reddit-failures]')
    }
    expect((await line()).exists()).toBe(false)
    expect((await line(1)).text()).toBe('1 lookup failed in the last 24 hours. Latest: Reddit did not answer in time.')
    expect((await line(50)).classes()).not.toContain('text-destructive')
    expect((await line(51)).classes()).toContain('text-destructive')
  })

  it('loads the current settings and saves only the changed switch', async () => {
    const { wrapper, input, save } = await open()
    expect(wrapper.text()).toContain('Reader reviews')
    expect(wrapper.text()).toContain('Reviews saved for 120 books.')
    expect(wrapper.text()).toContain(
      'Collects reviews: it reads Goodreads pages for books in the library in the background, and Goodreads may refuse these requests.',
    )
    expect(wrapper.text()).toContain('265 of 1,000 used this month')
    expect(wrapper.text()).toContain('300 are kept for recommendations.')
    expect(wrapper.text()).toContain('7 books looked up today')
    expect(wrapper.get('#discover-review-goodreadsReviews').attributes('aria-checked')).toBe('true')
    expect(input('redditReadsPerMonth').attributes('placeholder')).toBe('1,000')
    await wrapper.get('#discover-review-goodreadsReviews').trigger('click')
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ goodreadsReviews: false })
    expect(wrapper.get('#discover-review-goodreads-status').text()).toContain('Background Goodreads reviews are off.')
  })

  it.each([
    [0, 'Reviews saved for 0 books.', '0 books looked up today'],
    [1, 'Reviews saved for 1 book.', '1 book looked up today'],
    [2, 'Reviews saved for 2 books.', '2 books looked up today'],
  ])('renders the review counts for %i books', async (count, goodreadsText, redditText) => {
    mocks.load.mockResolvedValue({
      ...SAVED,
      goodreads: { ...SAVED.goodreads, booksWithReviews: count },
      reddit: { ...SAVED.reddit, booksToday: count },
    })
    const { wrapper } = await open()
    expect(wrapper.get('#discover-review-goodreads-status').text()).toContain(goodreadsText)
    expect(wrapper.get('#discover-review-reddit-books-status').text()).toContain(redditText)
  })

  it('shows the stop and restart even when the fill and provider are off', async () => {
    mocks.load.mockResolvedValue({
      ...SAVED,
      settings: { ...SAVED.settings, goodreadsReviews: false },
      goodreads: {
        ...SAVED.goodreads,
        enabled: false,
        on: false,
        off: true,
        lastStop: { at: '2026-12-30T12:00:00.000Z', status: 403, reason: 'refused' },
      },
    })
    const { wrapper } = await open()
    expect(wrapper.get('#discover-review-goodreadsReviews').attributes('aria-checked')).toBe('false')
    const status = wrapper.get('#discover-review-goodreads-status').text()
    expect(status).toContain('Background Goodreads reviews are off.')
    expect(status).toContain('Goodreads is off. Turn it on under Settings > Metadata > Providers.')
    expect(status).toMatch(/Last stopped .*2026: Goodreads refused the request \(403\)\./)
    const restart = wrapper.get('[data-restart-goodreads]')
    expect(restart.text()).toBe('Start again')
    await restart.trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ restartGoodreads: true })
  })

  it('shows the last Goodreads stop and restarts without saving other settings', async () => {
    mocks.load.mockResolvedValue({
      ...SAVED,
      goodreads: { ...SAVED.goodreads, off: true, lastStop: { at: '2026-12-30T12:00:00.000Z', status: 403, reason: 'refused' } },
      reddit: { ...SAVED.reddit, enabled: false },
    })
    mocks.save.mockResolvedValueOnce({ ...SAVED, reddit: { ...SAVED.reddit, enabled: false } })
    const { wrapper } = await open()
    expect(wrapper.text()).toMatch(/Last stopped .*2026: Goodreads refused the request \(403\)\./)
    expect(wrapper.text()).toContain('Stopped twice in a day. It stays off until you start it again.')
    await wrapper.get('#discover-review-goodreadsReviews').trigger('click')
    await wrapper.get('[data-restart-goodreads]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ restartGoodreads: true })
    expect(wrapper.get('#discover-review-goodreadsReviews').attributes('aria-checked')).toBe('false')
    expect(wrapper.find('[data-restart-goodreads]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Reddit is not set up on this server.')
    expect(wrapper.find('#discover-review-redditReadsPerMonth').exists()).toBe(false)
    expect(wrapper.find('#discover-review-redditBooksPerDay').exists()).toBe(false)
  })

  it('keeps zero distinct from an empty monthly cap and explains the credit stop', async () => {
    mocks.load.mockResolvedValue({ ...SAVED, reddit: { ...SAVED.reddit, stopped: 'credit' } })
    const { wrapper, input, save } = await open()
    expect(wrapper.text()).toContain('Stopped: the Reddit account is out of credit.')
    await input('redditReadsPerMonth').setValue('0')
    await input('redditBooksPerDay').setValue('0')
    await save()
    expect(mocks.save).toHaveBeenLastCalledWith({ redditReadsPerMonth: 0, redditBooksPerDay: 0 })
    await input('redditReadsPerMonth').setValue('')
    await save()
    expect(mocks.save).toHaveBeenLastCalledWith({ redditReadsPerMonth: null })
  })

  it('shows the server reserve next to the daily help and updates it after saving the monthly limit', async () => {
    mocks.load.mockResolvedValue({ ...SAVED, reddit: { ...SAVED.reddit, readsKeptForOpens: 100 } })
    mocks.save.mockResolvedValue({
      ...SAVED,
      settings: { ...SAVED.settings, redditReadsPerMonth: 370 },
      reddit: { ...SAVED.reddit, cap: 370, reviewCap: 70, reviewReads: 60, readsKeptForOpens: 10, background: 'monthly_reserve' },
    })
    const { wrapper, input, save } = await open()
    expect(wrapper.get('#discover-review-reddit-books-help').text()).toContain('100 of the monthly Reddit reads are kept for books someone opens.')
    await input('redditReadsPerMonth').setValue('370')
    await save()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ redditReadsPerMonth: 370 })
    expect(wrapper.get('#discover-review-reddit-reads-status').text()).toContain('265 of 370 used this month')
    expect(wrapper.get('#discover-review-reddit-books-help').text()).toContain('10 of the monthly Reddit reads are kept for books someone opens.')
    expect(wrapper.get('#discover-review-reddit-books-status').text()).toContain(
      'Background Reddit lookups have reached their monthly limit. The remaining review reads are reserved for books someone opens.',
    )
  })

  it.each([
    ['waiting', 'Waiting for the next eligible book.'],
    ['resting', 'Background Reddit lookups are resting.'],
    ['off', 'Background Reddit lookups are off.'],
  ] as const)('explains the shared daily cap and shows the %s status', async (background, status) => {
    mocks.load.mockResolvedValue({ ...SAVED, reddit: { ...SAVED.reddit, background } })
    const { wrapper } = await open()
    expect(wrapper.text()).toContain('being read, rated or reviewed, recently added, or recently read')
    expect(wrapper.text()).toContain('5 are kept for books someone opens')
    expect(wrapper.get('#discover-review-reddit-books-status').text()).toContain(status)
  })

  it('shows the configured server default when a saved override is cleared', async () => {
    mocks.load.mockResolvedValue({
      ...SAVED,
      settings: { ...SAVED.settings, redditReadsPerMonth: 500 },
      reddit: { ...SAVED.reddit, cap: 500, reviewCap: 200, defaultReads: 750 },
    })
    const { input } = await open()
    await input('redditReadsPerMonth').setValue('')
    expect(input('redditReadsPerMonth').attributes('placeholder')).toBe('750')
  })

  it('announces a failed save and retains the typed value', async () => {
    mocks.save.mockRejectedValueOnce(new Error('down'))
    const { wrapper, save } = await open()
    await wrapper.get('#discover-review-goodreadsReviews').trigger('click')
    await save()
    expect(wrapper.get('#discover-review-goodreadsReviews').attributes('aria-checked')).toBe('false')
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save the reader review settings')
    await save()
    expect(mocks.save).toHaveBeenLastCalledWith({ goodreadsReviews: false })
  })

  it('offers retry and links to the Goodreads provider when it is off', async () => {
    mocks.load.mockRejectedValueOnce(new Error('down'))
    const { wrapper } = await open()
    const error = wrapper.get('[role="alert"]')
    expect(error.text()).toContain('Could not load the reader review settings.')
    mocks.load.mockResolvedValue({ ...SAVED, goodreads: { ...SAVED.goodreads, enabled: false } })
    await error.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Goodreads is off. Turn it on under Settings > Metadata > Providers.')
    expect(wrapper.findAllComponents(RouterLinkStub).map((link) => link.props('to'))).toContainEqual({ name: 'settings-metadata-providers' })
  })

  it('does not load or show controls without app settings permission', async () => {
    mocks.allowed = false
    const { wrapper } = await open()
    expect(mocks.load).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('Reader reviews')
  })
})
