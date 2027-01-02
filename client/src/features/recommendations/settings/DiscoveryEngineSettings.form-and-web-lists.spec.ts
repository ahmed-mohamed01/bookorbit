import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { DEFAULT_DISCOVERY_CONFIG, Permission } from '@bookorbit/types'

import { PAGE_AI, PAGE_CRITICS, PAGE_MODELS, PAGE_REVIEWS, PAGE_TASTE, PAGE_STATUS, PAGE_WEB } from './discovery-page.fixture'
import type { WebListsSettings, WebListsStatus } from '../api/web-lists'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  hasPermission: vi.fn<(permission: string) => boolean>(),
  toastError: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))

import DiscoveryEngineSettings from './DiscoveryEngineSettings.vue'

const CONFIG_PATH = '/api/v1/discover/config'
const TASTE_PATH = '/api/v1/recommendations/taste-ranking'
const MODELS_PATH = '/api/v1/recommendations/taste-ranking/models'
const CRITICS_PATH = '/api/v1/recommendations/critic-sites/settings'
const REVIEWS_PATH = '/api/v1/recommendations/review-fetching'
const WEB_PATH = '/api/v1/recommendations/web-lists/settings'
const STATUS_PATH = '/api/v1/recommendations/web-lists/status'
const RUN_PATH = '/api/v1/recommendations/web-lists/run'
const AI_PATH = '/api/v1/admin/ai/settings'

const WEB: WebListsSettings = {
  ...PAGE_WEB,
  searchUrl: 'http://192.168.1.10:8082',
  modelUrl: 'http://192.168.1.10:11434',
  model: 'qwen3:8b',
  localJobs: ['reviews', 'lists'],
  localTimeoutSeconds: 120,
}

type State = {
  config: typeof DEFAULT_DISCOVERY_CONFIG
  taste: typeof PAGE_TASTE
  models: typeof PAGE_MODELS
  critics: typeof PAGE_CRITICS
  reviews: typeof PAGE_REVIEWS
  web: WebListsSettings
  webLoad: 'ok' | 'fail'
  webPut: 'ok' | 'fail'
  webGate: Promise<void> | null
  status: WebListsStatus
  runStarted: boolean
}

let state: State

function body(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>
}

function putBody(path: string): Record<string, unknown> {
  return body(mocks.api.mock.calls.find(([called, init]) => called === path && init?.method === 'PUT')![1])
}

async function answer(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  if (path === CONFIG_PATH) return Response.json(method === 'PUT' ? body(init) : state.config)
  if (path === TASTE_PATH) return Response.json(method === 'PUT' ? body(init) : state.taste)
  if (path === MODELS_PATH) return Response.json(state.models)
  if (path === CRITICS_PATH) {
    if (method === 'PUT') {
      const change = body(init) as { site: 'kirkus' | 'bookmarks'; enabled: boolean }
      return Response.json({ ...state.critics, [change.site]: change.enabled })
    }
    return Response.json(state.critics)
  }
  if (path === REVIEWS_PATH) {
    if (method === 'PUT') {
      const change = body(init) as Partial<typeof PAGE_REVIEWS.settings>
      return Response.json({ ...state.reviews, settings: { ...state.reviews.settings, ...change } })
    }
    return Response.json(state.reviews)
  }
  if (path === WEB_PATH) {
    if (method === 'GET' && state.webLoad === 'fail') return new Response(null, { status: 503 })
    if (method === 'PUT' && state.webPut === 'fail') return Response.json({ message: 'Server URLs must be http or https' }, { status: 400 })
    if (method === 'PUT' && state.webGate) await state.webGate
    return Response.json(method === 'PUT' ? body(init) : state.web)
  }
  if (path === STATUS_PATH) return Response.json(state.status)
  if (path === RUN_PATH) return Response.json({ started: state.runStarted })
  if (path === AI_PATH) return Response.json({ ...PAGE_AI, features: [{ id: 'discover-opinions', settings: { enabled: true } }] })
  return new Response(null, { status: 404 })
}

function allow(...permissions: Permission[]): void {
  const granted = new Set<string>(permissions)
  mocks.hasPermission.mockImplementation((permission) => granted.has(permission))
}

async function open() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: DiscoveryEngineSettings },
      { path: '/other', component: { render: () => null } },
    ],
  })
  await router.push('/')
  const wrapper = mount(RouterView, { global: { plugins: [router], stubs: { RouterLink: RouterLinkStub } }, attachTo: document.body })
  await flushPromises()
  const saveButton = () => wrapper.findAll('button').find((button) => button.text() === 'Save Discovery')!
  const save = async () => {
    await saveButton().trigger('click')
    await flushPromises()
  }
  const calls = (method: string) => mocks.api.mock.calls.filter(([, init]) => init?.method === method).map(([path]) => path)
  const worker = (job: string) => wrapper.get(`[data-job="${job}"] [aria-checked="true"]`).text()
  return { wrapper, router, save, saveButton, calls, worker }
}

beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
  state = {
    config: { ...DEFAULT_DISCOVERY_CONFIG, audible: { ...DEFAULT_DISCOVERY_CONFIG.audible }, goodreads: { ...DEFAULT_DISCOVERY_CONFIG.goodreads } },
    taste: PAGE_TASTE,
    models: PAGE_MODELS,
    critics: PAGE_CRITICS,
    reviews: PAGE_REVIEWS,
    web: { ...WEB, localJobs: [...WEB.localJobs] },
    webLoad: 'ok',
    webPut: 'ok',
    webGate: null,
    status: PAGE_STATUS,
    runStarted: true,
  }
  mocks.api.mockImplementation(answer)
})

describe('Discovery settings form and web list controls', () => {
  it('blocks saving without a source or with a time limit out of range', async () => {
    const { wrapper, save, saveButton, calls } = await open()

    await wrapper.get('#discovery-audible').trigger('click')
    expect(wrapper.text()).toContain('Turn on at least one source, or turn discovery off.')
    expect(saveButton().attributes('disabled')).toBeDefined()
    await save()

    await wrapper.get('#discovery-audible').trigger('click')
    for (const value of ['5', '301', '']) {
      await wrapper.get('#discover-ai-timeout').setValue(value)
      expect(saveButton().attributes('disabled')).toBeDefined()
      expect(wrapper.text()).toContain('Enter 15 to 300 seconds.')
      await save()
    }
    expect(calls('PUT')).toEqual([])
  })

  it('takes no edits while a save is on its way', async () => {
    let release!: () => void
    state.webGate = new Promise((resolve) => {
      release = resolve
    })
    const { wrapper, save } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    const controls = ['#discover-ai-search', '[data-job="feel"] button', '#discover-critic-kirkus']
    const locked = () => controls.map((selector) => wrapper.get(selector).element.matches(':disabled'))
    expect(locked()).toEqual([false, false, false])

    await save()
    expect(locked()).toEqual([true, true, true])
    release()
    await flushPromises()
    expect(locked()).toEqual([false, false, false])
  })

  it('has a submit button, so Enter in a field saves', async () => {
    const { wrapper, calls } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')

    wrapper.get<HTMLButtonElement>('button[type="submit"]').element.click()
    await flushPromises()

    expect(calls('PUT')).toEqual([WEB_PATH])
  })

  it('asks before leaving with unsaved changes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      const { wrapper, router } = await open()
      await wrapper.get('#discovery-dashboard').trigger('click')

      await router.push('/other')

      expect(confirm).toHaveBeenCalledOnce()
      expect(router.currentRoute.value.path).toBe('/')
    } finally {
      confirm.mockRestore()
    }
  })

  it('puts everything back on discard', async () => {
    const { wrapper, worker } = await open()
    await wrapper.get('#discovery-dashboard').trigger('click')
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper.get('#discover-taste-ranking').trigger('click')
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')
    const redditBooks = wrapper.get<HTMLInputElement>('#discover-review-redditBooksPerDay')
    await redditBooks.setValue(String(PAGE_REVIEWS.settings.redditBooksPerDay + 1))
    expect(redditBooks.element.valueAsNumber).toBe(PAGE_REVIEWS.settings.redditBooksPerDay + 1)

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Discard')!
      .trigger('click')
    await flushPromises()

    expect(wrapper.get('#discovery-dashboard').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('#discover-critic-kirkus').attributes('aria-checked')).toBe('false')
    expect(wrapper.get('#discover-taste-ranking').attributes('aria-checked')).toBe('false')
    expect((wrapper.get('#discover-ai-search').element as HTMLInputElement).value).toBe('http://192.168.1.10:8082')
    expect(redditBooks.element.valueAsNumber).toBe(PAGE_REVIEWS.settings.redditBooksPerDay)
    expect(worker('reviews')).toBe('Ollama')
    expect(wrapper.text()).toContain('No unsaved changes')
  })

  it('turns Collider on, and says when it has been refusing', async () => {
    const { wrapper, save, calls } = await open()
    expect(wrapper.find('[data-testid="discover-ai-collider-blocked"]').exists()).toBe(false)

    await wrapper.get('#discover-ai-collider').trigger('click')
    await save()

    expect(calls('PUT')).toEqual([WEB_PATH])
    expect(putBody(WEB_PATH).collider).toBe(true)

    state.web = { ...state.web, collider: true }
    state.status = { running: false, nextRunAt: null, last: null, colliderBlocked: true }
    expect((await open()).wrapper.find('[data-testid="discover-ai-collider-blocked"]').exists()).toBe(true)
  })

  it('saves who does each AI job and an emptied search address, without sending the sources again', async () => {
    const { wrapper, save, calls } = await open()
    await wrapper.findAll('[data-job="feel"] [role="radio"]')[1]!.trigger('click')
    await wrapper.findAll('[data-job="lists"] [role="radio"]')[0]!.trigger('click')
    await wrapper.get('#discover-ai-timeout').setValue('60')
    await wrapper.get('#discover-ai-search').setValue('')

    await save()

    expect(calls('PUT')).toEqual([WEB_PATH])
    expect(putBody(WEB_PATH)).toEqual({
      ...WEB,
      searchUrl: null,
      localJobs: ['reviews', 'feel'],
      localTimeoutSeconds: 60,
    })
  })

  it('shows the Fast model on every job without an Ollama address, and remembers the picks', async () => {
    const { wrapper, worker } = await open()
    expect(worker('reviews')).toBe('Ollama')

    await wrapper.get('#discover-ai-ollama').setValue('')
    expect(worker('reviews')).toBe('Fast model')
    expect(wrapper.find('#discover-ai-model').exists()).toBe(false)

    await wrapper.get('#discover-ai-ollama').setValue('http://192.168.1.20:11434')
    expect(worker('reviews')).toBe('Ollama')
  })

  it('saves an emptied Ollama address whatever its hidden fields hold, keeping their saved values', async () => {
    const { wrapper, save, calls } = await open()
    await wrapper.get('#discover-ai-timeout').setValue('5')
    await wrapper.get('#discover-ai-model').setValue('')
    await wrapper.get('#discover-ai-ollama').setValue('')

    await save()

    expect(calls('PUT')).toEqual([WEB_PATH])
    expect(putBody(WEB_PATH)).toEqual({
      ...WEB,
      modelUrl: null,
    })
  })

  it('follows a search until it ends, then offers the next one and stops polling', async () => {
    vi.useFakeTimers()
    try {
      const { wrapper, calls } = await open()
      const run = wrapper.get('[data-testid="discover-ai-run"]')
      await run.trigger('click')
      await flushPromises()
      expect(calls('POST')).toEqual([RUN_PATH])
      expect(run.attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="discover-ai-last-run"]').text()).toBe('Searching now.')

      const list = { listId: 'web:1', title: 'Best Books', url: 'https://example.com/best', books: ['A'] }
      state.status = { running: false, nextRunAt: null, last: { startedAt: new Date().toISOString(), lists: [list] } }
      await vi.advanceTimersByTimeAsync(5_000)

      expect(run.attributes('disabled')).toBeUndefined()
      expect(wrapper.get('[data-testid="discover-ai-found"]').text()).toContain('Best Books')
      const asked = mocks.api.mock.calls.filter(([path]) => path === STATUS_PATH).length
      await vi.advanceTimersByTimeAsync(20_000)
      expect(mocks.api.mock.calls.filter(([path]) => path === STATUS_PATH)).toHaveLength(asked)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [false, 'Turn this on and save first.'],
    [true, 'Save your changes first.'],
  ])('says why it cannot search yet (on: %s)', async (enabled, reason) => {
    state.web = { ...state.web, enabled }
    const { wrapper } = await open()
    await wrapper.get('#discover-ai-search').setValue('http://elsewhere:8082')

    expect(wrapper.get('[data-testid="discover-ai-run"]').attributes('title')).toBe(reason)
  })

  it('offers a retry for the web section that did not load', async () => {
    state.webLoad = 'fail'
    const { wrapper } = await open()

    expect(wrapper.find('#discover-ai-search').exists()).toBe(false)
    const failed = wrapper.findAll('[role="alert"]').find((entry) => entry.text().includes("Could not load Discover's settings."))!
    state.webLoad = 'ok'
    await failed.get('button').trigger('click')
    await flushPromises()

    expect(wrapper.find('#discover-ai-search').exists()).toBe(true)
  })
})
