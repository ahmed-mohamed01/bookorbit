import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { DEFAULT_DISCOVERY_CONFIG, type DiscoverMatchModels, type DiscoverTasteRanking } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoveryEngineSettings from '../settings/DiscoveryEngineSettings.vue'
import { REVIEW_FETCHING_FIXTURE } from './review-fetching.fixture'

const auth = vi.hoisted(() => ({ admin: true }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => auth.admin }) }))
const { api } = vi.hoisted(() => ({ api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>() }))
vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  api,
  NetworkError: class NetworkError extends Error {},
}))

vi.mock('vue-router', async (original) => ({ ...(await original<object>()), onBeforeRouteLeave: vi.fn<() => void>() }))

const saveButton = (wrapper: VueWrapper) => wrapper.findAll('button').find((button) => button.text() === 'Save Discovery')!

const endpoint = '/api/v1/recommendations/taste-ranking'
const SETTINGS: DiscoverTasteRanking = { enabled: false, connectionId: null, model: null }
const MODELS: DiscoverMatchModels = {
  suggested: { connectionId: 7, model: 'test-matcher' },
  connections: [
    { id: 7, name: 'Local AI', models: ['test-matcher', 'other-matcher'] },
    { id: 8, name: 'Unlisted', models: null },
  ],
}

let settings: DiscoverTasteRanking
let models: DiscoverMatchModels

beforeEach(() => {
  auth.admin = true
  settings = SETTINGS
  models = MODELS
  api.mockReset()
  api.mockImplementation(async (path, init) => {
    if (path.endsWith('/discover/config')) return Response.json(DEFAULT_DISCOVERY_CONFIG)
    if (path === endpoint) return init?.method === 'PUT' ? Response.json(JSON.parse(String(init.body))) : Response.json(settings)
    if (path === `${endpoint}/models`) return Response.json(models)
    if (path.endsWith('/review-fetching')) return Response.json(REVIEW_FETCHING_FIXTURE)
    if (path.endsWith('/critic-sites/settings')) return Response.json({ kirkus: false, bookmarks: false, offReason: {}, searchReady: true })
    if (path.endsWith('/web-lists/settings')) {
      return Response.json({ enabled: true, searchUrl: null, modelUrl: null, model: '', localJobs: [], localTimeoutSeconds: 60, collider: false })
    }
    if (path.endsWith('/web-lists/status')) return Response.json({ running: false, nextRunAt: null, last: null })
    if (path.endsWith('/admin/ai/settings'))
      return Response.json({
        slots: { fast: { connectionId: 7, model: 'test-fast' } },
        features: [{ id: 'discover-opinions', settings: { enabled: true } }],
      })
    return new Response(null, { status: 404 })
  })
})

async function open() {
  const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const button = (wrapper: VueWrapper, text: string) => wrapper.findAll('button').find((entry) => entry.text() === text)!

it('chooses a compatible connection and a matching model before enabling ranking', async () => {
  const wrapper = await open()
  const ranking = wrapper.get('#discover-taste-ranking')
  expect(ranking.attributes('aria-checked')).toBe('false')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('No matching model chosen.')
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect(ranking.attributes('aria-describedby')).toBe('discover-taste-help discover-taste-reason')

  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Change')!
    .trigger('click')
  const connection = wrapper.get('#discover-taste-connection')
  expect(connection.findAll('option').map((option) => option.text())).toEqual(['None', 'Local AI', 'Unlisted'])
  await connection.setValue(7)
  expect(
    wrapper
      .get('#discover-taste-model')
      .findAll('option')
      .map((option) => option.text()),
  ).toEqual(['None', 'test-matcher', 'other-matcher', 'Other model'])
  await wrapper.get('#discover-taste-model').setValue('test-matcher')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: test-matcher at Local AI')

  await ranking.trigger('click')
  expect(ranking.attributes('aria-checked')).toBe('true')
  expect(ranking.attributes('aria-describedby')).toBe('discover-taste-help')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(api).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({ method: 'PUT', body: '{"enabled":true,"connectionId":7,"model":"test-matcher"}' }),
  )
  expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('says why Save is off when the provider is set to none with the switch on', async () => {
  settings = { enabled: true, connectionId: 7, model: 'test-matcher' }
  const wrapper = await open()
  const ranking = wrapper.get('#discover-taste-ranking')
  expect(ranking.attributes('aria-describedby')).toBe('discover-taste-help')

  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Change')!
    .trigger('click')
  const none = wrapper.get('#discover-taste-connection option')
  ;(none.element as HTMLOptionElement).selected = true
  await wrapper.get('#discover-taste-connection').trigger('change')

  expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('No matching model chosen.')
  expect(ranking.attributes('aria-checked')).toBe('true')
  wrapper.unmount()
})

it('takes a typed model for a provider that cannot list its models', async () => {
  settings = { enabled: false, connectionId: 8, model: null }
  const wrapper = await open()

  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Change')!
    .trigger('click')
  const model = wrapper.get('#discover-taste-model')
  expect(model.element.tagName).toBe('INPUT')
  await model.setValue('local-embed')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: local-embed at Unlisted')
  wrapper.unmount()
})

it('keeps the switch disabled until the model list arrives without moving focus from another field', async () => {
  const answer = api.getMockImplementation()!
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  api.mockImplementation((path, init) => (path === `${endpoint}/models` ? pending : answer(path, init)))

  const wrapper = mount(DiscoveryEngineSettings, { global: { stubs: { RouterLink: RouterLinkStub } }, attachTo: document.body })
  await flushPromises()
  const ranking = wrapper.get('#discover-taste-ranking')
  expect(ranking.attributes('disabled')).toBeDefined()
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Loading the models...')

  await button(wrapper, 'Change').trigger('click')
  expect(wrapper.get('[data-testid="discover-taste-models-loading"]').text()).toBe('Loading...')
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)

  const search = wrapper.get<HTMLInputElement>('#discover-ai-search').element
  search.focus()
  expect(document.activeElement).toBe(search)
  release(Response.json(MODELS))
  await flushPromises()
  expect(ranking.attributes('disabled')).toBeUndefined()
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect(wrapper.find('[data-testid="discover-taste-models-loading"]').exists()).toBe(false)
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(true)
  expect(document.activeElement).toBe(search)
  wrapper.unmount()
})

it('allows the switch after the model list fails, and offers its retry', async () => {
  const answer = api.getMockImplementation()!
  api.mockImplementation((path, init) => (path === `${endpoint}/models` ? Promise.resolve(new Response(null, { status: 503 })) : answer(path, init)))
  const wrapper = await open()
  const ranking = wrapper.get('#discover-taste-ranking')

  expect(ranking.attributes('disabled')).toBeUndefined()
  await ranking.trigger('click')
  expect(ranking.attributes('aria-checked')).toBe('false')
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)
  expect(wrapper.text()).toContain('Could not list the models.')
  expect(button(wrapper, 'Retry').attributes('disabled')).toBeUndefined()
  wrapper.unmount()
})

it('keeps the saved provider and model when the model list fails', async () => {
  settings = { enabled: true, connectionId: 8, model: 'local-embed' }
  const answer = api.getMockImplementation()!
  api.mockImplementation((path, init) => (path === `${endpoint}/models` ? Promise.resolve(new Response(null, { status: 503 })) : answer(path, init)))
  const wrapper = await open()
  await flushPromises()

  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: local-embed')
  await button(wrapper, 'Change').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Could not list the models.')
  expect(wrapper.text()).not.toContain('Saved connection unavailable')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: local-embed')
  wrapper.unmount()
})

it('says a saved connection is unavailable only once the list has arrived without it', async () => {
  settings = { enabled: true, connectionId: 9, model: 'old-model' }
  const wrapper = await open()

  await button(wrapper, 'Change').trigger('click')
  expect(
    wrapper
      .get('#discover-taste-connection')
      .findAll('option')
      .map((option) => option.text()),
  ).toContain('Saved connection unavailable')
  wrapper.unmount()
})

it('uses the suggestion only when no provider is chosen, and otherwise asks for a model', async () => {
  settings = { enabled: false, connectionId: 8, model: null }
  const wrapper = await open()
  const ranking = wrapper.get('#discover-taste-ranking')

  await ranking.trigger('click')

  expect(ranking.attributes('aria-checked')).toBe('false')
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect((wrapper.get('#discover-taste-connection').element as HTMLSelectElement).value).toBe('8')
  expect(wrapper.get('#discover-taste-model').element.tagName).toBe('INPUT')
  wrapper.unmount()
})

it.each([
  { choice: 'nothing chosen', connectionId: null },
  { choice: 'an unchanged provider and no model', connectionId: 8 },
])('opens Change on the provider and closes with $choice', async ({ connectionId }) => {
  settings = { ...SETTINGS, connectionId }
  const wrapper = await open()

  await button(wrapper, 'Change').trigger('click')
  await flushPromises()
  expect(document.activeElement?.id).toBe('discover-taste-connection')
  expect(wrapper.get<HTMLSelectElement>('#discover-taste-connection').element.value).toBe(String(connectionId ?? ''))
  expect(button(wrapper, 'Close').attributes('disabled')).toBeUndefined()

  await button(wrapper, 'Close').trigger('click')
  await flushPromises()
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)
  expect(document.activeElement?.id).toBe('discover-taste-change')
  wrapper.unmount()
})

it('closes the choice when the provider is changed to None with ranking off', async () => {
  settings = { enabled: false, connectionId: 7, model: 'test-matcher' }
  const wrapper = await open()

  await button(wrapper, 'Change').trigger('click')
  await wrapper.get('#discover-taste-connection').setValue('')
  expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  expect(button(wrapper, 'Close').attributes('disabled')).toBeUndefined()
  await button(wrapper, 'Close').trigger('click')
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)
  wrapper.unmount()
})

it('marks a provider that has no model and gives the reason as its description', async () => {
  settings = { enabled: false, connectionId: 8, model: 'old-model' }
  const wrapper = await open()

  await button(wrapper, 'Change').trigger('click')
  const model = wrapper.get('#discover-taste-model')
  await model.setValue('')
  expect(model.attributes('aria-invalid')).toBe('true')
  expect(model.attributes('aria-describedby')).toBe('discover-taste-reason')
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect(button(wrapper, 'Close').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('tells the admin to add an AI connection first when none can be used', async () => {
  models = { suggested: null, connections: [] }
  const wrapper = await open()

  const line = wrapper.get('[data-testid="discover-taste-no-connection"]')
  expect(line.text()).toBe('Add an AI connection first in AI settings.')
  expect(line.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'settings-admin-ai' })
  wrapper.unmount()
})

it('lets the translated message place the AI settings link', async () => {
  models = { suggested: null, connections: [] }
  const original = i18n.global.t('discoverAi.taste.noConnection', { link: '{link}' })
  i18n.global.mergeLocaleMessage('en', { discoverAi: { taste: { noConnection: '{link} is where you add an AI connection.' } } })
  const wrapper = await open()
  try {
    expect(wrapper.get('[data-testid="discover-taste-no-connection"]').text()).toBe('AI settings is where you add an AI connection.')
  } finally {
    wrapper.unmount()
    i18n.global.mergeLocaleMessage('en', { discoverAi: { taste: { noConnection: original } } })
  }
})

it('lets long model names and provider errors wrap', async () => {
  settings = { enabled: true, connectionId: 7, model: 'a-very-long-model-name-that-cannot-break' }
  const wrapper = await open()

  expect(wrapper.get('[data-testid="discover-taste-model-line"]').classes()).toContain('wrap-anywhere')
  wrapper.unmount()
})

it('fills in the suggested model when the switch is turned on', async () => {
  const wrapper = await open()

  await wrapper.get('#discover-taste-ranking').trigger('click')

  expect(wrapper.get('#discover-taste-ranking').attributes('aria-checked')).toBe('true')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: test-matcher at Local AI')
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(false)
  wrapper.unmount()
})

it('stays off and asks for a choice when nothing is suggested', async () => {
  models = { ...MODELS, suggested: null }
  const wrapper = await open()

  await wrapper.get('#discover-taste-ranking').trigger('click')

  expect(wrapper.get('#discover-taste-ranking').attributes('aria-checked')).toBe('false')
  expect(wrapper.get('#discover-taste-reason').text()).toBe('Choose a matching model first.')
  expect(wrapper.find('#discover-taste-connection').exists()).toBe(true)
  wrapper.unmount()
})

it('says what the switch does, under its own title', async () => {
  const wrapper = await open()
  expect(wrapper.get('[data-testid="discover-taste-settings"]').attributes('aria-label')).toBe('Taste ranking')
  expect(wrapper.text()).toContain('Off is Discover as it is today.')
  expect(wrapper.text()).toContain('which can cost money')
  expect(wrapper.text()).toContain('costs very little')
  expect(wrapper.text()).toContain('until enough books are read')
  expect(wrapper.text()).toContain('keeps what was read')
  wrapper.unmount()
})

it('shows and reads nothing for someone who may not change the app settings', async () => {
  auth.admin = false
  const wrapper = await open()
  expect(wrapper.text()).toBe('')
  expect(api).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('discards unsaved choices', async () => {
  const wrapper = await open()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Change')!
    .trigger('click')
  await wrapper.get('#discover-taste-connection').setValue(7)
  await wrapper.get('#discover-taste-model').setValue('test-matcher')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Discard')!
    .trigger('click')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('No matching model chosen.')
  expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('offers another model name beside the listed ones', async () => {
  const wrapper = await open()
  await button(wrapper, 'Change').trigger('click')
  await wrapper.get('#discover-taste-connection').setValue(7)
  const model = wrapper.get('#discover-taste-model')
  expect(model.findAll('option').map((option) => option.text())).toEqual(['None', 'test-matcher', 'other-matcher', 'Other model'])
  expect(wrapper.find('#discover-taste-model-name').exists()).toBe(false)

  await model.setValue(model.findAll('option').at(-1)!.element.value)
  await wrapper.get('#discover-taste-model-name').setValue('test-matcher')
  expect(wrapper.find('#discover-taste-model-name').exists()).toBe(true)
  await wrapper.get('#discover-taste-model-name').setValue('paraphrase-multilingual')
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: paraphrase-multilingual at Local AI')

  await model.setValue('other-matcher')
  expect(wrapper.find('#discover-taste-model-name').exists()).toBe(false)
  expect(wrapper.get('[data-testid="discover-taste-model-line"]').text()).toBe('Matching model: other-matcher at Local AI')
  wrapper.unmount()
})

it('shows a saved model that is not listed in the text field', async () => {
  settings = { enabled: true, connectionId: 7, model: 'my-alias' }
  const wrapper = await open()
  await button(wrapper, 'Change').trigger('click')

  expect(wrapper.get<HTMLInputElement>('#discover-taste-model-name').element.value).toBe('my-alias')
  const select = wrapper.get<HTMLSelectElement>('#discover-taste-model').element
  expect(select.options[select.selectedIndex]!.text).toBe('Other model')
  wrapper.unmount()
})
