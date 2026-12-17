import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'

import { NotificationType, Permission, type NotificationItem } from '@bookorbit/types'
import { compileIcuCatalog } from '@/i18n/icu'
import en from '@/locales/en.json'
import MonitoredReleaseActions from './MonitoredReleaseActions.vue'

const mockApi = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/lib/api', () => ({ api: (...args: unknown[]) => mockApi(...args) }))

const toastError = vi.fn<(message: string) => void>()
vi.mock('vue-sonner', () => ({ toast: { error: (message: string) => toastError(message) } }))

const permissions = vi.hoisted(() => ({ granted: new Set<string>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => permissions.granted.has(name) }),
}))

function mountActions(notification: NotificationItem) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: compileIcuCatalog(en, 'en') } })
  return mount(MonitoredReleaseActions, { props: { notification }, global: { plugins: [i18n] } })
}

describe('MonitoredReleaseActions', () => {
  const release = (): NotificationItem => ({
    id: 1,
    read: false,
    count: 1,
    createdAt: '2026-08-21T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
    type: NotificationType.MonitoredReleaseAvailable,
    title: 'New release: Dune',
    message: 'Dune is out as an ebook and an audiobook',
    actionUrl: '/monitored/authors/a1',
    meta: { monitorAuthorId: 'a1', workId: 'w 1', formats: ['ebook', 'audiobook'], releaseDates: {} },
  })

  beforeEach(() => {
    mockApi.mockReset()
    toastError.mockReset()
    permissions.granted = new Set([Permission.BookRequestAccess])
  })

  it('offers one request button per format', async () => {
    const wrapper = mountActions(release())

    expect(wrapper.get('[data-testid="notification-request-ebook"]').text()).toBe('Request ebook')
    expect(wrapper.get('[data-testid="notification-request-audiobook"]').text()).toBe('Request audiobook')
  })

  it('requests the format with auto-download and marks it requested', async () => {
    let resolve!: (value: unknown) => void
    mockApi.mockReturnValue(new Promise((r) => (resolve = r)))
    const wrapper = mountActions(release())

    await wrapper.get('[data-testid="notification-request-ebook"]').trigger('click')

    expect(mockApi).toHaveBeenCalledExactlyOnceWith('/api/v1/monitored/works/w%201/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'ebook', autoDownload: true }),
    })
    const pending = wrapper.get('[data-testid="notification-request-ebook"]')
    expect(pending.attributes('disabled')).toBeDefined()
    expect(pending.find('.animate-spin').exists()).toBe(true)

    resolve({ ok: true, status: 200, json: () => Promise.resolve({ requestIds: { ebook: 9 } }) })
    await flushPromises()

    const done = wrapper.get('[data-testid="notification-request-ebook"]')
    expect(done.text()).toBe('Requested')
    expect(done.attributes('disabled')).toBeDefined()
    expect(done.find('.lucide-check').exists()).toBe(true)
    expect(wrapper.get('[data-testid="notification-request-audiobook"]').text()).toBe('Request audiobook')
  })

  it('says so and returns to idle when the request fails', async () => {
    mockApi.mockResolvedValue({ ok: false, status: 409, json: () => Promise.resolve({ message: 'Work is not monitored' }) })
    const wrapper = mountActions(release())

    await wrapper.get('[data-testid="notification-request-ebook"]').trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledExactlyOnceWith('Work is not monitored')
    const button = wrapper.get('[data-testid="notification-request-ebook"]')
    expect(button.text()).toBe('Request ebook')
    expect(button.attributes('disabled')).toBeUndefined()
  })

  it('offers no request buttons without the request permission', async () => {
    permissions.granted = new Set()
    const wrapper = mountActions(release())

    expect(wrapper.find('[data-testid="notification-request-ebook"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="notification-request-audiobook"]').exists()).toBe(false)
  })

  it('shows nothing for other notification types', () => {
    const wrapper = mountActions({ ...release(), type: NotificationType.BookRequestSubmitted })

    expect(wrapper.find('button').exists()).toBe(false)
  })
})
