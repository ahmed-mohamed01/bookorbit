import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import DiscoverTasteRankingSettings from './DiscoverTasteRankingSettings.vue'

const auth = vi.hoisted(() => ({ admin: true }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => auth.admin }) }))
const { api } = vi.hoisted(() => ({ api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>() }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))

const endpoint = '/api/v1/recommendations/taste-ranking'
const settings = { enabled: false, connectionId: null, model: null }

beforeEach(() => {
  auth.admin = true
  api.mockReset()
  api.mockImplementation(async (path, init) => {
    if (path === endpoint) return init?.method === 'PUT' ? new Response(String(init.body)) : Response.json(settings)
    if (path.endsWith('/connections'))
      return Response.json([
        { id: 7, name: 'Local AI', apiType: 'openai-chat', usable: true },
        { id: 8, name: 'Messages', apiType: 'anthropic-messages', usable: true },
      ])
    if (path.endsWith('/connections/7/models')) return Response.json({ listed: true, models: [{ id: 'test-matcher' }] })
    return new Response(null, { status: 404 })
  })
})

it('chooses a compatible connection and a matching model before enabling ranking', async () => {
  const wrapper = mount(DiscoverTasteRankingSettings)
  await flushPromises()
  const ranking = wrapper.get('[role="switch"]')
  expect(ranking.attributes('disabled')).toBeDefined()
  const reason = () => wrapper.find(`#${ranking.attributes('aria-describedby')}`)
  expect(reason().text()).toBe('Choose a provider and a matching model first.')
  expect(wrapper.get('select').text()).toContain('Local AI')
  expect(wrapper.get('select').text()).not.toContain('Messages')
  await wrapper.get('select').setValue(7)
  await flushPromises()
  expect(wrapper.get('datalist option').attributes('value')).toBe('test-matcher')
  expect(ranking.attributes('disabled')).toBeDefined()
  await wrapper.get('#discover-taste-model').setValue(' test-matcher ')
  expect(ranking.attributes('aria-describedby')).toBeUndefined()
  await ranking.trigger('click')
  expect(ranking.attributes('aria-checked')).toBe('true')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(api).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({ method: 'PUT', body: '{"enabled":true,"connectionId":7,"model":"test-matcher"}' }),
  )
  expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('says why Save is off when the provider is set to none with the switch on', async () => {
  const answer = api.getMockImplementation()!
  api.mockImplementation(async (path, init) =>
    path === endpoint ? Response.json({ enabled: true, connectionId: 7, model: 'test-matcher' }) : answer(path, init),
  )
  const wrapper = mount(DiscoverTasteRankingSettings)
  await flushPromises()
  const ranking = wrapper.get('[role="switch"]')
  expect(ranking.attributes('aria-describedby')).toBeUndefined()
  const none = wrapper.get('select option')
  ;(none.element as HTMLOptionElement).selected = true
  await wrapper.get('select').trigger('change')
  expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()
  expect(wrapper.find(`#${ranking.attributes('aria-describedby')}`).text()).toBe('Choose a provider and a matching model first.')
  expect(ranking.attributes('disabled')).toBeUndefined()
  wrapper.unmount()
})

it('says what the switch does, under its own title', async () => {
  const wrapper = mount(DiscoverTasteRankingSettings)
  await flushPromises()
  expect(wrapper.get('h3').text()).toBe('Discovery')
  expect(wrapper.text()).toContain('Off is Discover as it is today.')
  expect(wrapper.text()).toContain('can cost money')
  expect(wrapper.text()).toContain('until enough books are read')
  expect(wrapper.text()).toContain('keeps what was read')
  wrapper.unmount()
})

it('shows and reads nothing for someone who may not change the app settings', async () => {
  auth.admin = false
  const wrapper = mount(DiscoverTasteRankingSettings)
  await flushPromises()
  expect(wrapper.text()).toBe('')
  expect(api).not.toHaveBeenCalled()
  wrapper.unmount()
})
