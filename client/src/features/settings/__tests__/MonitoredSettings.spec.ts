import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiMock, toastErrorMock, toastSuccessMock } = vi.hoisted(() => ({
  apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  toastErrorMock: vi.fn<(message: string) => void>(),
  toastSuccessMock: vi.fn<(message: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: apiMock }))
vi.mock('vue-sonner', () => ({
  toast: { error: toastErrorMock, success: toastSuccessMock },
}))

import MonitoredSettings from '../MonitoredSettings.vue'

function response(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 400,
    json: vi.fn<() => Promise<unknown>>().mockResolvedValue(body),
  } as unknown as Response
}

async function mountSettings() {
  const wrapper = mount(MonitoredSettings)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountSettings>>

const saveButton = (wrapper: Wrapper) => wrapper.findAll('button').find((button) => button.text().startsWith('Save'))!
const segment = (wrapper: Wrapper, label: string) => wrapper.findAll('[role="radio"]').find((button) => button.text() === label)!

describe('MonitoredSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'PUT') return response(JSON.parse(String(init.body)))
      return response({ refreshCooldownMinutes: 10, syncEnabled: true, syncIntervalHours: 12, releaseProbeEnabled: true })
    })
  })

  it('loads the current server settings', async () => {
    const wrapper = await mountSettings()

    expect(apiMock).toHaveBeenCalledWith('/api/v1/monitored/settings')
    expect((wrapper.get('#monitored-refresh-cooldown').element as HTMLInputElement).value).toBe('10')
    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('12 h')
    expect(wrapper.find('#monitored-sync-interval').exists()).toBe(false)
  })

  it('saves every changed setting together through the protected endpoint', async () => {
    const wrapper = await mountSettings()
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    await wrapper.get('#monitored-refresh-cooldown').setValue('30')
    await segment(wrapper, 'Day').trigger('click')
    await wrapper.get('[aria-label="Check release dates per format"]').trigger('click')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenLastCalledWith('/api/v1/monitored/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshCooldownMinutes: 30, syncEnabled: true, syncIntervalHours: 24, releaseProbeEnabled: false }),
    })
    expect(toastSuccessMock).toHaveBeenCalledOnce()
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('takes an interval of its own under Other, and refuses one out of range', async () => {
    const wrapper = await mountSettings()
    await segment(wrapper, 'Other').trigger('click')
    await wrapper.get('#monitored-sync-interval').setValue('0')
    expect(wrapper.text()).toContain('from 1 to 168')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    await wrapper.get('#monitored-sync-interval').setValue('24')
    expect(wrapper.find('#monitored-sync-interval').exists()).toBe(true)
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('refuses a wait out of range or empty', async () => {
    const wrapper = await mountSettings()
    for (const value of ['0', '']) {
      await wrapper.get('#monitored-refresh-cooldown').setValue(value)
      await saveButton(wrapper).trigger('click')
      expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    }
    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the edits when saving fails', async () => {
    const wrapper = await mountSettings()
    apiMock.mockResolvedValue(response({}, false))
    await wrapper.get('#monitored-refresh-cooldown').setValue('30')
    await saveButton(wrapper).trigger('click')
    await flushPromises()
    expect(toastErrorMock).toHaveBeenCalledOnce()
    expect((wrapper.get('#monitored-refresh-cooldown').element as HTMLInputElement).value).toBe('30')
  })
})
