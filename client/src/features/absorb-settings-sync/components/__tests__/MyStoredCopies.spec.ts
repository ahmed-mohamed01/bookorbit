import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  download: vi.fn<(blob: Blob, name: string) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/lib/download', () => ({ triggerBlobDownload: mocks.download }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))

import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import MyStoredCopies from '../MyStoredCopies.vue'

const BASE = '/api/v1/absorb-settings-sync'
const AT = new Date(2026, 11, 10, 18, 51).toISOString()

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function version(id: number, deviceName: string | null = 'Pixel 8 Pro') {
  return { id, createdAt: AT, deviceName, devicePlatform: 'android', appVersion: '1.0', bytes: 2048 }
}

function serve(routes: Record<string, () => Response>) {
  mocks.api.mockImplementation((path) => Promise.resolve(routes[path.slice(BASE.length)]?.() ?? json({}, 404)))
}

async function mountSection() {
  const wrapper = mount(MyStoredCopies)
  await flushPromises()
  return wrapper
}

async function exported(): Promise<Record<string, unknown>> {
  return JSON.parse(await mocks.download.mock.calls[0]![0].text()) as Record<string, unknown>
}

describe('MyStoredCopies', () => {
  beforeEach(() => Object.values(mocks).forEach((mock) => mock.mockReset()))

  it('lists every copy and exports the one clicked', async () => {
    serve({
      '/versions': () => json({ versions: [version(9), version(4, null)] }),
      '/versions/4': () =>
        json({
          settings: {
            version: 5,
            accounts: [{}],
            customHeaders: {},
            pendingSyncs: [],
            settingsSync: {},
            fork: { scoped: { fork_corner_style: 'absorb' } },
            settings: { theme: 'dark', trustAllCerts: true },
          },
          updatedAt: AT,
        }),
    })
    const wrapper = await mountSection()

    const rows = wrapper.findAll('[data-testid="stored-copy"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('Pixel 8 Pro')

    await rows[1]!.get('[data-testid="stored-copy-export"]').trigger('click')
    await flushPromises()

    expect(mocks.download.mock.calls[0]![1]).toBe('lectern_backup_2026-12-10_1851.absorb')
    expect(await exported()).toEqual({
      version: 5,
      createdAt: '2026-12-10T18:51:00',
      fork: { scoped: { fork_corner_style: 'absorb' } },
      settings: { theme: 'dark' },
    })
  })

  it('deletes an older copy after a confirmation, and never offers the latest', async () => {
    let stored = [version(9), version(4)]
    mocks.api.mockImplementation((path, init) => {
      if (init?.method !== 'DELETE') return Promise.resolve(json({ versions: stored }))
      stored = stored.filter(({ id }) => !path.endsWith(`/${id}`))
      return Promise.resolve(new Response(null, { status: 204 }))
    })
    const wrapper = await mountSection()
    const buttons = wrapper.findAll('[data-testid="stored-copy-delete"]')
    expect(buttons).toHaveLength(1)

    await buttons[0]!.trigger('click')
    expect(stored).toHaveLength(2)
    wrapper.getComponent(ConfirmDialog).vm.$emit('confirm')
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith(`${BASE}/versions/4`, { method: 'DELETE' })
    expect(wrapper.findAll('[data-testid="stored-copy"]')).toHaveLength(1)
    expect(wrapper.getComponent(ConfirmDialog).props('open')).toBe(false)
  })

  it('keeps the copy and says so when deleting fails', async () => {
    mocks.api.mockImplementation((_path, init) =>
      Promise.resolve(init?.method === 'DELETE' ? json({}, 500) : json({ versions: [version(9), version(4)] })),
    )
    const wrapper = await mountSection()
    await wrapper.get('[data-testid="stored-copy-delete"]').trigger('click')
    wrapper.getComponent(ConfirmDialog).vm.$emit('confirm')
    await flushPromises()

    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't delete this copy.")
    expect(wrapper.findAll('[data-testid="stored-copy"]')).toHaveLength(2)
  })

  it('folds a long history until asked', async () => {
    serve({ '/versions': () => json({ versions: [1, 2, 3, 4, 5, 6, 7].map((id) => version(id)) }) })
    const wrapper = mount(MyStoredCopies, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="stored-copy"]')).toHaveLength(5)

    await wrapper.get('[data-testid="stored-copy-show-all"]').trigger('click')
    expect(wrapper.findAll('[data-testid="stored-copy"]')).toHaveLength(7)
    expect(wrapper.find('[data-testid="stored-copy-show-all"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.findAll('[data-testid="stored-copy-export"]')[5]!.element)
    wrapper.unmount()
  })

  it('offers the latest copy when the server has no history for it', async () => {
    serve({
      '/versions': () => json({ versions: [] }),
      '': () => json({ settings: { version: null, device: { name: 'Old phone' } }, updatedAt: AT }),
    })
    const wrapper = await mountSection()
    expect(wrapper.get('[data-testid="stored-copy"]').text()).toContain('Old phone')

    await wrapper.get('[data-testid="stored-copy-export"]').trigger('click')
    await flushPromises()
    expect(await exported()).toMatchObject({ version: 3, createdAt: '2026-12-10T18:51:00' })
  })

  it('refuses to export the latest copy once a newer upload replaced it', async () => {
    let updatedAt = AT
    serve({ '/versions': () => json({ versions: [] }), '': () => json({ settings: { theme: 'dark' }, updatedAt }) })
    const wrapper = await mountSection()
    updatedAt = '2026-12-11T09:00:00.000Z'
    await wrapper.get('[data-testid="stored-copy-export"]').trigger('click')
    await flushPromises()

    expect(mocks.download).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('says when nothing is stored, sync is off, or loading fails', async () => {
    serve({})
    expect((await mountSection()).text()).toContain('You have no stored settings yet.')

    serve({ '/versions': () => json({ errorCode: 'ABSORB_SETTINGS_SYNC_DISABLED' }, 403) })
    expect((await mountSection()).text()).toContain('Settings sync is turned off on this server.')

    serve({ '/versions': () => json({}, 500) })
    const failed = await mountSection()
    expect(failed.text()).toContain("Couldn't load your stored settings.")
    serve({ '/versions': () => json({ versions: [version(1)] }) })
    await failed.get('[data-testid="my-stored-copies-retry"]').trigger('click')
    await flushPromises()
    expect(failed.findAll('[data-testid="stored-copy"]')).toHaveLength(1)
  })

  it('reports a copy that could not be exported', async () => {
    serve({ '/versions': () => json({ versions: [version(9)] }) })
    const wrapper = await mountSection()
    await wrapper.get('[data-testid="stored-copy-export"]').trigger('click')
    await flushPromises()

    expect(mocks.download).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't export this copy.")
  })
})
