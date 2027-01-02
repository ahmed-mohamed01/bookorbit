import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, type DiscoverMatchModels } from '@bookorbit/types'
import FieldRulesSaveBar from '@/features/settings/metadata-preferences/components/FieldRulesSaveBar.vue'

import { PAGE_AI, PAGE_CONFIG, PAGE_CRITICS, PAGE_MODELS, PAGE_REVIEWS, PAGE_STATUS, PAGE_TASTE, PAGE_WEB } from './discovery-page.fixture'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  hasPermission: vi.fn<(permission: string) => boolean>(),
  toastError: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), onBeforeRouteLeave: vi.fn<() => void>() }))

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

type State = {
  config: typeof PAGE_CONFIG
  configLoad: 'ok' | 'fail'
  taste: typeof PAGE_TASTE
  tasteLoad: 'ok' | 'fail'
  models: DiscoverMatchModels
  critics: typeof PAGE_CRITICS
  reviews: typeof PAGE_REVIEWS
  web: typeof PAGE_WEB
  aiEnabled: boolean
  tasteSaveFails: boolean
}

let state: State

function body(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>
}

async function answer(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  if (path === CONFIG_PATH) {
    if (method === 'GET' && state.configLoad === 'fail') return new Response(null, { status: 503 })
    return Response.json(method === 'PUT' ? body(init) : state.config)
  }
  if (path === TASTE_PATH) {
    if (method === 'GET' && state.tasteLoad === 'fail') return new Response(null, { status: 503 })
    if (method === 'PUT' && state.tasteSaveFails) {
      return Response.json({ message: 'The provider refused the model.' }, { status: 400 })
    }
    return Response.json(method === 'PUT' ? body(init) : state.taste)
  }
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
  if (path === WEB_PATH) return Response.json(method === 'PUT' ? body(init) : state.web)
  if (path === STATUS_PATH) return Response.json(PAGE_STATUS)
  if (path === RUN_PATH) return Response.json({ started: true })
  if (path === AI_PATH) {
    return Response.json({ ...PAGE_AI, features: [{ id: 'discover-opinions', settings: { enabled: state.aiEnabled } }] })
  }
  return new Response(null, { status: 404 })
}

function allow(...permissions: Permission[]): void {
  const granted = new Set<string>(permissions)
  mocks.hasPermission.mockImplementation((permission) => granted.has(permission))
}

const saveButton = (wrapper: VueWrapper) => wrapper.findAll('button').find((button) => button.text() === 'Save Discovery')!

async function open() {
  const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  const save = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  const checked = (id: string) => wrapper.get(`#${id}`).attributes('aria-checked') === 'true'
  const calls = (method: string) => mocks.api.mock.calls.filter(([, init]) => init?.method === method).map(([path]) => path)
  return { wrapper, save, checked, calls }
}

beforeEach(() => {
  vi.resetAllMocks()
  state = {
    config: PAGE_CONFIG,
    configLoad: 'ok',
    taste: PAGE_TASTE,
    tasteLoad: 'ok',
    models: PAGE_MODELS,
    critics: PAGE_CRITICS,
    reviews: PAGE_REVIEWS,
    web: PAGE_WEB,
    aiEnabled: true,
    tasteSaveFails: false,
  }
  mocks.api.mockImplementation(answer)
})

describe('the one Discovery settings page', () => {
  it('shows every section in order, in one form', async () => {
    allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.findAll('form')).toHaveLength(1)
    expect(wrapper.findAll('h3').map((heading) => heading.text())).toEqual([
      'Your picks',
      'Sources',
      'Critic reviews',
      'Reader reviews',
      'Book lists from the web',
      'Who does the AI work',
      'Where to show recommendations',
    ])
    expect(wrapper.text()).toContain('Enable discovery')
    expect(wrapper.get('#discovery-enabled').attributes('aria-checked')).toBe('true')
  })

  it('says which Goodreads is which', async () => {
    allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.get('[data-source="goodreads"]').text()).toContain('Finds similar books')
    expect(wrapper.get('[data-source="goodreads"]').text()).not.toContain('also enjoyed')
    expect(wrapper.get('#discover-review-goodreads-help').text()).toContain('Collects reviews:')
    expect(wrapper.get('#discover-review-goodreads-help').text()).not.toContain('similar books')
  })

  it('says the search server is below, without a link', async () => {
    state.critics = { ...PAGE_CRITICS, searchReady: false }
    allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
    const { wrapper } = await open()

    const search = wrapper.get('[data-testid="discover-critic-search"]')
    expect(search.text()).toContain('the search server below')
    expect(search.find('a').exists()).toBe(false)
  })

  it('shows the AI feature state and links to the AI page', async () => {
    allow(Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.get('[data-testid="discover-ai-for-discover-state"]').text()).toBe('On')
    expect(wrapper.findComponent(RouterLinkStub).props('to')).toEqual({ name: 'settings-admin-ai' })
  })

  it('shows the AI feature as off when the feature is off', async () => {
    state.aiEnabled = false
    allow(Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.get('[data-testid="discover-ai-for-discover-state"]').text()).toBe('Off')
  })

  it('does not say the AI feature is on while no Fast model is chosen', async () => {
    const answered = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (path, init) =>
      path === AI_PATH
        ? Response.json({
            slots: { fast: { connectionId: null, model: null } },
            features: [{ id: 'discover-opinions', settings: { enabled: true } }],
          })
        : answered(path, init),
    )
    allow(Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.get('[data-testid="discover-ai-for-discover-state"]').text()).toBe('No Fast model chosen')
  })
})

describe('what holds back a save', () => {
  beforeEach(() => allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings))

  it('saves another part while both sources are stored off and unchanged', async () => {
    state.config = {
      ...state.config,
      enabled: true,
      audible: { ...state.config.audible, enabled: false },
      goodreads: { ...state.config.goodreads, enabled: false },
    }
    const { wrapper, save, calls } = await open()

    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()

    expect(calls('PUT')).toEqual([CRITICS_PATH])
  })

  it('keeps the taste and review fields locked while their save is on its way', async () => {
    state.taste = { enabled: false, connectionId: 7, model: 'qwen/qwen3-embedding-8b' }
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const answered = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (path, init) => {
      if (init?.method === 'PUT') await gate
      return answered(path, init)
    })
    const { wrapper, save } = await open()
    await wrapper.get('#discover-taste-change').trigger('click')
    await wrapper.get('#discover-taste-ranking').trigger('click')
    await wrapper.get('#discover-review-redditBooksPerDay').setValue(33)
    await save()

    const fields = [
      '#discover-taste-connection',
      '#discover-taste-model',
      '#discover-review-redditBooksPerDay',
      '#discover-review-redditReadsPerMonth',
    ]
    for (const field of fields) expect(wrapper.get(field).element.matches(':disabled')).toBe(true)
    release()
    await flushPromises()
  })
})

describe('the permissions of one page', () => {
  it('opens for metadata config alone and requests nothing else', async () => {
    allow(Permission.ManageMetadataConfig)
    const { wrapper } = await open()

    expect(wrapper.find('form').exists()).toBe(true)
    expect(wrapper.find('#discovery-enabled').exists()).toBe(true)
    expect(wrapper.find('#discover-taste-ranking').exists()).toBe(false)
    expect(wrapper.find('#discover-critic-kirkus').exists()).toBe(false)
    expect(wrapper.find('#discover-review-goodreadsReviews').exists()).toBe(false)
    expect(wrapper.find('[data-testid="discover-web-lists"]').exists()).toBe(false)
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([CONFIG_PATH])
  })

  it('opens for app settings alone and requests nothing else', async () => {
    allow(Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.find('form').exists()).toBe(true)
    expect(wrapper.find('#discovery-enabled').exists()).toBe(false)
    expect(wrapper.find('[data-source="audible"]').exists()).toBe(false)
    expect(wrapper.find('#discovery-book').exists()).toBe(false)
    expect(wrapper.find('#discover-taste-ranking').exists()).toBe(true)
    expect(wrapper.find('#discover-critic-kirkus').exists()).toBe(true)
    expect(wrapper.find('#discover-review-goodreadsReviews').exists()).toBe(true)
    expect(wrapper.find('[data-testid="discover-web-lists"]').exists()).toBe(true)
    expect(mocks.api.mock.calls.map(([path]) => path)).not.toContain(CONFIG_PATH)
  })

  it('shows everything to someone with both permissions', async () => {
    allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
    const { wrapper } = await open()

    expect(wrapper.findAll('h3')).toHaveLength(7)
    expect(mocks.api.mock.calls.map(([path]) => path)).toContain(CONFIG_PATH)
    expect(mocks.api.mock.calls.map(([path]) => path)).toContain(TASTE_PATH)
  })

  it('shows nothing and asks for nothing without either permission', async () => {
    allow()
    const { wrapper } = await open()

    expect(wrapper.text()).toBe('')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(mocks.api).not.toHaveBeenCalled()
  })
})

describe('saving the page', () => {
  beforeEach(() => {
    allow(Permission.ManageMetadataConfig, Permission.ManageAppSettings)
  })

  it('sends only the parts that changed, from one save bar', async () => {
    const { wrapper, save, calls } = await open()

    await wrapper.get('#discovery-goodreads').trigger('click')
    await wrapper.get('#discover-taste-ranking').trigger('click')
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper.get('#discover-review-goodreadsReviews').trigger('click')
    await wrapper.get('#discover-ai-search').setValue('http://search.local:8082')
    await save()

    expect(wrapper.findAll('form')).toHaveLength(1)
    expect(calls('PUT').sort()).toEqual([CONFIG_PATH, CRITICS_PATH, REVIEWS_PATH, TASTE_PATH, WEB_PATH].sort())
    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith('Settings saved.')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('sends nothing when no part changed', async () => {
    const { save, calls } = await open()

    await save()

    expect(calls('PUT')).toEqual([])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('keeps the config load error and Retry when discarding a change in another section', async () => {
    state.configLoad = 'fail'
    const { wrapper } = await open()
    const configError = () => wrapper.findAll('[role="alert"]').find((alert) => alert.text().includes('Could not load discovery settings.'))

    expect(configError()?.get('button').text()).toBe('Retry')
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Discard')!
      .trigger('click')

    expect(configError()?.get('button').text()).toBe('Retry')
    state.configLoad = 'ok'
    await configError()!.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#discovery-enabled').exists()).toBe(true)
  })

  it.each([
    ['adding', 'http://search.example:8080', null],
    ['removing', '', PAGE_WEB.searchUrl],
  ])('refreshes critic search readiness after %s the search address', async (_, input, original) => {
    state.web = { ...state.web, searchUrl: original }
    state.critics = { ...state.critics, searchReady: Boolean(original) }
    mocks.api.mockImplementation(async (path, init) => {
      if (path === WEB_PATH && init?.method === 'PUT') {
        const searchUrl = body(init).searchUrl as string | null
        state.critics = { ...state.critics, searchReady: Boolean(searchUrl) }
      }
      return answer(path, init)
    })
    const { wrapper, save } = await open()
    const searchNeeded = () => wrapper.find('[data-testid="discover-critic-search"]').exists()
    expect(searchNeeded()).toBe(!original)

    await wrapper.get('#discover-ai-search').setValue(input)
    await save()

    expect(searchNeeded()).toBe(!input)
    expect(mocks.api.mock.calls.filter(([path, init]) => path === CRITICS_PATH && !init?.method)).toHaveLength(2)
  })

  it('waits for the critic save before refreshing and keeps a failed critic edit', async () => {
    let finishCritics!: (response: Response) => void
    mocks.api.mockImplementation(async (path, init) => {
      if (path === CRITICS_PATH && init?.method === 'PUT') return new Promise((resolve) => (finishCritics = resolve))
      if (path === WEB_PATH && init?.method === 'PUT') state.critics = { ...state.critics, searchReady: false }
      return answer(path, init)
    })
    const { wrapper, save, checked } = await open()
    const criticReads = () => mocks.api.mock.calls.filter(([path, init]) => path === CRITICS_PATH && !init?.method)
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await wrapper.get('#discover-ai-search').setValue('')
    await save()

    expect(criticReads()).toHaveLength(1)
    finishCritics(new Response(null, { status: 503 }))
    await flushPromises()

    expect(criticReads()).toHaveLength(2)
    expect(wrapper.find('[data-testid="discover-critic-search"]').exists()).toBe(true)
    expect(checked('discover-critic-kirkus')).toBe(true)
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('leaves the loaded critic settings visible when their refresh fails', async () => {
    const { wrapper, save, checked } = await open()
    mocks.api.mockImplementation(async (path, init) => {
      if (path === CRITICS_PATH && !init?.method) return new Response(null, { status: 503 })
      return answer(path, init)
    })
    mocks.api.mockClear()
    await wrapper.get('#discover-ai-search').setValue('')
    await save()

    expect(mocks.api.mock.calls.filter(([path, init]) => path === CRITICS_PATH && !init?.method)).toHaveLength(1)
    const critics = wrapper.get('[data-testid="discover-critic-settings"]')
    expect(critics.find('[role="alert"]').exists()).toBe(false)
    expect(critics.find('[data-testid="discover-critic-search"]').exists()).toBe(false)
    expect(checked('discover-critic-kirkus')).toBe(false)
    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith('Settings saved.')
  })

  it.each(['address unchanged', 'address save failed'])('does not refresh critic settings when the %s', async (reason) => {
    const { wrapper, save, calls } = await open()
    mocks.api.mockClear()
    if (reason === 'address save failed') {
      mocks.api.mockImplementation(async (path, init) => {
        if (path === WEB_PATH && init?.method === 'PUT') return new Response(null, { status: 503 })
        return answer(path, init)
      })
      await wrapper.get('#discover-ai-search').setValue('')
    } else {
      await wrapper.get('#discover-ai-collider').trigger('click')
    }
    await save()

    expect(calls('PUT')).toEqual([WEB_PATH])
    expect(mocks.api.mock.calls.some(([path]) => path === CRITICS_PATH)).toBe(false)
  })

  it('does not send when the form itself rejects a bad search address', async () => {
    const { wrapper, calls } = await open()

    await wrapper.get('#discover-ai-search').setValue('not a url')
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(calls('PUT')).toEqual([])
  })

  it('says which value blocks the save', async () => {
    const { wrapper } = await open()
    const bar = wrapper.getComponent(FieldRulesSaveBar)

    await wrapper.get('#discovery-audible').trigger('click')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    expect(bar.get('[role="alert"]').text()).toBe('Turn on at least one source, or turn discovery off.')

    await wrapper.get('#discovery-audible').trigger('click')
    await wrapper.get('#discover-ai-ollama').setValue('http://192.168.1.20:11434')
    await wrapper.get('#discover-ai-timeout').setValue('5')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    expect(bar.get('[role="alert"]').text()).toBe('Enter 15 to 300 seconds.')
  })

  it('says the reader review limits block the save when Reddit books per day is 501', async () => {
    const { wrapper, save, calls } = await open()

    await wrapper.get('#discover-review-redditBooksPerDay').setValue('501')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.getComponent(FieldRulesSaveBar).get('[role="alert"]').text()).toBe('Check the reader review limits.')
    await save()
    expect(calls('PUT')).toEqual([])
  })

  it('says a missing model blocks the save', async () => {
    state.taste = { enabled: true, connectionId: 7, model: 'qwen/qwen3-embedding-8b' }
    const { wrapper } = await open()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Change')!
      .trigger('click')
    await wrapper.get('#discover-taste-connection').setValue('')

    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.getComponent(FieldRulesSaveBar).get('[role="alert"]').text()).toBe('Choose a matching model first.')
  })

  it('keeps the edits of a part that fails and saves the others', async () => {
    state.tasteSaveFails = true
    const { wrapper, save, checked, calls } = await open()

    await wrapper.get('#discover-taste-ranking').trigger('click')
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()

    expect(calls('PUT').sort()).toEqual([CRITICS_PATH, TASTE_PATH].sort())
    expect(wrapper.get('[data-testid="discover-taste-test-error"]').text()).toContain('The provider refused the model.')
    expect(wrapper.find('#discover-taste-connection').exists()).toBe(true)
    expect([checked('discover-taste-ranking'), checked('discover-critic-kirkus')]).toEqual([true, true])
    expect(mocks.toastError).toHaveBeenCalledWith("Could not save Discover's settings")
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    mocks.api.mockClear()
    await save()
    expect(calls('PUT')).toEqual([TASTE_PATH])
  })

  it('keeps a section usable when another fails to load', async () => {
    state.tasteLoad = 'fail'
    const { wrapper, save } = await open()

    expect(wrapper.find('#discover-taste-ranking').exists()).toBe(false)
    expect(wrapper.find('#discover-critic-kirkus').exists()).toBe(true)
    await wrapper.get('#discover-critic-kirkus').trigger('click')
    await save()
    expect(mocks.api).toHaveBeenCalledWith(CRITICS_PATH, expect.objectContaining({ method: 'PUT' }))
  })
})

describe('the matching model', () => {
  beforeEach(() => {
    allow(Permission.ManageAppSettings)
  })

  it('fills in the suggestion when the switch is turned on', async () => {
    const { wrapper, checked } = await open()

    await wrapper.get('#discover-taste-ranking').trigger('click')

    expect(checked('discover-taste-ranking')).toBe(true)
    expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: qwen/qwen3-embedding-8b at OpenRouter')
    expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)
  })

  it('stays off and asks for a choice when nothing is suggested', async () => {
    state.models = { suggested: null, connections: PAGE_MODELS.connections }
    const { wrapper, checked } = await open()

    await wrapper.get('#discover-taste-ranking').trigger('click')

    expect(checked('discover-taste-ranking')).toBe(false)
    expect(wrapper.text()).toContain('Choose a matching model first.')
    expect(wrapper.find('#discover-taste-connection').exists()).toBe(true)
    expect(wrapper.find('#discover-taste-model').exists()).toBe(true)
  })

  it('opens the choice on Change and lists only the models that can do the job', async () => {
    state.taste = { enabled: true, connectionId: 7, model: 'qwen/qwen3-embedding-8b' }
    const { wrapper } = await open()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Change')!
      .trigger('click')

    const models = wrapper.get('#discover-taste-model')
    expect(models.findAll('option').map((option) => option.text())).toEqual([
      'None',
      'qwen/qwen3-embedding-8b',
      'qwen/qwen3-embedding-4b',
      'Other model',
    ])
    await models.setValue('qwen/qwen3-embedding-4b')
    expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: qwen/qwen3-embedding-4b at OpenRouter')
  })

  it('takes a typed model for a provider that cannot list its models', async () => {
    state.taste = { enabled: true, connectionId: 8, model: null }
    const { wrapper } = await open()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Change')!
      .trigger('click')

    const model = wrapper.get('#discover-taste-model')
    expect(model.element.tagName).toBe('INPUT')
    await model.setValue('local-embed')
    expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: local-embed at Local AI')
  })

  it('shows a failed test next to the matching model and keeps the choice open', async () => {
    state.tasteSaveFails = true
    const { wrapper, save, checked } = await open()

    await wrapper.get('#discover-taste-ranking').trigger('click')
    await save()

    expect(checked('discover-taste-ranking')).toBe(true)
    expect(wrapper.get('[data-testid="discover-taste-test-error"]').text()).toContain('The provider refused the model.')
    expect(wrapper.get('[data-testid="discover-taste-test-error"]').classes()).toContain('wrap-anywhere')
    expect(wrapper.find('#discover-taste-connection').exists()).toBe(true)

    await wrapper.get('#discover-taste-model').setValue('qwen/qwen3-embedding-4b')
    expect(wrapper.find('[data-testid="discover-taste-test-error"]').exists()).toBe(false)
  })
})
