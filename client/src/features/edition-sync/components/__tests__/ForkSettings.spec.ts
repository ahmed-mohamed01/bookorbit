import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Permission,
  type EditionSyncAdminSettings,
  type EditionSyncAdminStatus,
  type EditionSyncSettings,
  type UpdateEditionSyncAdminSettingsPayload,
  type UpsertEditionSyncSettingsPayload,
} from '@bookorbit/types'
import { adminStatus } from '../../lib/__tests__/list-fixtures'

const mocks = vi.hoisted(() => ({
  hasPermission: vi.fn<(name: string) => boolean>(),
  booksLoad: vi.fn<() => Promise<void>>(),
  fetchMine: vi.fn<() => Promise<EditionSyncSettings>>(),
  updateMine: vi.fn<(payload: UpsertEditionSyncSettingsPayload) => Promise<EditionSyncSettings>>(),
  fetchStatus: vi.fn<() => Promise<EditionSyncAdminStatus>>(),
  fetchServer: vi.fn<() => Promise<EditionSyncAdminSettings>>(),
  updateServer: vi.fn<(payload: UpdateEditionSyncAdminSettingsPayload) => Promise<EditionSyncAdminSettings>>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('../../api/edition-sync.api', () => ({
  fetchEditionSyncSettings: mocks.fetchMine,
  updateEditionSyncSettings: mocks.updateMine,
  fetchEditionSyncAdminStatus: mocks.fetchStatus,
  fetchEditionSyncAdminSettings: mocks.fetchServer,
  updateEditionSyncAdminSettings: mocks.updateServer,
  startEditionSyncRun: vi.fn<() => Promise<EditionSyncAdminStatus>>(),
  stopEditionSyncRun: vi.fn<() => Promise<EditionSyncAdminStatus>>(),
  clearUnusedEditionSyncData: vi.fn<() => Promise<{ deleted: number; freedBytes: number }>>(),
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }))
vi.mock('../EditionSyncIndexingCard.vue', () => ({ default: { template: '<div data-section="indexing" />' } }))
vi.mock('../EditionSyncBooksList.vue', () => ({
  default: {
    props: ['runActive'],
    setup: (_: unknown, { expose }: { expose: (exposed: Record<string, unknown>) => void }) => expose({ load: mocks.booksLoad }),
    template: '<div data-section="books" />',
  },
}))

import ForkSettings from '@/features/settings/ForkSettings.vue'
import { invalidateEditionSyncSettings, useEditionSyncSettings } from '../../composables/useEditionSyncSettings'

const MINE: EditionSyncSettings = { enabled: true, effectiveEnabled: true, disabledReason: null, bookSyncMode: 'selected_only' }
const SERVER: EditionSyncAdminSettings = { enabled: true, cronExpression: '0 2 * * *', runHours: 8, onFilesChanged: 'next_run', updatedAt: null }

function allow(...granted: string[]) {
  mocks.hasPermission.mockImplementation((name) => granted.includes(name))
}

async function mountPage() {
  const wrapper = mount(ForkSettings)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountPage>>

const headings = (wrapper: Wrapper) => wrapper.findAll('section h2, section h3').map((node) => node.text())
const sections = (wrapper: Wrapper) => wrapper.findAll('[data-section]').map((node) => node.attributes('data-section'))
const saveButton = (wrapper: Wrapper) => wrapper.findAll('button').find((button) => button.text().startsWith('Save'))!

async function save(wrapper: Wrapper) {
  await saveButton(wrapper).trigger('click')
  await flushPromises()
}

enableAutoUnmount(afterEach)

describe('ForkSettings, the Edition sync page', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset())
    invalidateEditionSyncSettings()
    useEditionSyncSettings().settings.value = null
    mocks.fetchMine.mockResolvedValue(MINE)
    mocks.updateMine.mockImplementation(async (payload) => ({ ...MINE, ...payload }))
    mocks.fetchStatus.mockResolvedValue(adminStatus())
    mocks.fetchServer.mockResolvedValue(SERVER)
    mocks.updateServer.mockImplementation(async (payload) => ({ ...SERVER, ...payload }))
  })

  it('shows an admin the server switch, their books, the schedule, indexing and the books', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    expect(headings(wrapper)).toEqual(['On this server', 'Your books', 'When to index', "When a book's files change"])
    expect(sections(wrapper)).toEqual(['server', 'indexing', 'books'])
  })

  it('shows a reader only their own books, and loads no admin state', async () => {
    allow(Permission.EditionSync)
    const wrapper = await mountPage()
    expect(headings(wrapper)).toEqual(['Your books'])
    expect(sections(wrapper)).toEqual(['books'])
    expect(mocks.fetchServer).not.toHaveBeenCalled()
  })

  it('leaves out the own books for an admin without the edition sync permission', async () => {
    allow(Permission.ManageAppSettings)
    const wrapper = await mountPage()
    expect(headings(wrapper)).not.toContain('Your books')
    expect(sections(wrapper)).toEqual(['server', 'indexing'])
    expect(mocks.fetchMine).not.toHaveBeenCalled()
  })

  it('says there is nothing to configure when neither permission is held', async () => {
    allow()
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain('nothing to configure')
    expect(mocks.fetchMine).not.toHaveBeenCalled()
  })

  it('saves the own books on their own and reloads the list', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    expect(wrapper.get('#edition-sync-scope-selectedOnly').attributes('aria-checked')).toBe('true')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()

    await wrapper.get('#edition-sync-scope-allEligible').trigger('click')
    expect(mocks.updateMine).not.toHaveBeenCalled()
    await save(wrapper)

    expect(mocks.updateMine).toHaveBeenCalledExactlyOnceWith({ bookSyncMode: 'all_eligible' })
    expect(mocks.updateServer).not.toHaveBeenCalled()
    expect(mocks.booksLoad).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('saves the server settings on their own, then asks again what they mean for the reader', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    await wrapper.get('#edition-sync-files-immediate').trigger('click')
    await save(wrapper)

    expect(mocks.updateServer).toHaveBeenCalledExactlyOnceWith({ onFilesChanged: 'immediate' })
    expect(mocks.updateMine).not.toHaveBeenCalled()
    expect(mocks.fetchMine).toHaveBeenCalledTimes(2)
  })

  it('hides the own books once the server switch is saved as off', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="edition-sync-admin-enabled"]').trigger('click')
    expect(headings(wrapper)).toContain('Your books')
    expect(mocks.updateServer).not.toHaveBeenCalled()

    await save(wrapper)
    expect(mocks.updateServer).toHaveBeenCalledExactlyOnceWith({ enabled: false })
    expect(headings(wrapper)).not.toContain('Your books')
  })

  it('saves both parts at once, without a read in between that could lose the own edit', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    mocks.fetchMine.mockRejectedValue(new Error('server down'))
    await wrapper.get('#edition-sync-files-immediate').trigger('click')
    await wrapper.get('#edition-sync-scope-allEligible').trigger('click')
    await save(wrapper)

    expect(mocks.updateServer).toHaveBeenCalledExactlyOnceWith({ onFilesChanged: 'immediate' })
    expect(mocks.updateMine).toHaveBeenCalledExactlyOnceWith({ bookSyncMode: 'all_eligible' })
    expect(mocks.fetchMine).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)
  })

  it('saves the own part when the server part fails, and keeps the server edit', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    mocks.updateServer.mockRejectedValue(new Error('nope'))
    const wrapper = await mountPage()
    await wrapper.get('#edition-sync-files-immediate').trigger('click')
    await wrapper.get('#edition-sync-scope-allEligible').trigger('click')
    await save(wrapper)

    expect(mocks.updateMine).toHaveBeenCalledExactlyOnceWith({ bookSyncMode: 'all_eligible' })
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(wrapper.get('#edition-sync-files-immediate').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('#edition-sync-scope-allEligible').attributes('aria-checked')).toBe('true')
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('keeps an own edit in view when only the server part saved, even as off', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    mocks.updateMine.mockRejectedValue(new Error('nope'))
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="edition-sync-admin-enabled"]').trigger('click')
    await wrapper.get('#edition-sync-scope-allEligible').trigger('click')
    await save(wrapper)

    expect(mocks.toastError).toHaveBeenCalledWith('nope')
    expect(wrapper.get('#edition-sync-scope-allEligible').attributes('aria-checked')).toBe('true')
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('says the own settings could not be read again after a server save, with a way to retry', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    const wrapper = await mountPage()
    mocks.fetchMine.mockRejectedValueOnce(new Error('server down'))
    await wrapper.get('#edition-sync-files-immediate').trigger('click')
    await save(wrapper)
    expect(wrapper.get('[role="alert"]').text()).toContain('server down')

    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="edition-sync-mine"]').exists()).toBe(true)
  })

  it('keeps the own settings and books when the server settings cannot be loaded', async () => {
    allow(Permission.EditionSync, Permission.ManageAppSettings)
    mocks.fetchServer.mockRejectedValueOnce(new Error('server down'))
    const wrapper = await mountPage()
    expect(wrapper.get('[role="alert"]').text()).toContain('could not be loaded')
    expect(headings(wrapper)).toEqual(['Your books'])
    expect(sections(wrapper)).toEqual(['books'])

    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(sections(wrapper)).toEqual(['server', 'indexing', 'books'])
  })

  it('keeps the server settings when only their status cannot be loaded', async () => {
    allow(Permission.ManageAppSettings)
    mocks.fetchStatus.mockRejectedValue(new Error('server down'))
    const wrapper = await mountPage()
    expect(sections(wrapper)).toEqual(['server', 'indexing'])
  })

  it('cannot save an invalid run window, and Discard brings the stored one back', async () => {
    allow(Permission.ManageAppSettings)
    const wrapper = await mountPage()
    await wrapper.get('#edition-sync-hours').setValue('99')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Discard')!
      .trigger('click')
    expect((wrapper.get('#edition-sync-hours').element as HTMLInputElement).value).toBe('8')
    await wrapper.get('#edition-sync-hours').setValue('6')
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('keeps the edits and says why when a save fails', async () => {
    allow(Permission.EditionSync)
    mocks.updateMine.mockRejectedValue(new Error('nope'))
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="edition-sync-mine"]').trigger('click')
    await save(wrapper)

    expect(mocks.toastError).toHaveBeenCalledWith('nope')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.booksLoad).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="edition-sync-mine"]').attributes('aria-checked')).toBe('false')
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('shows no controls until the settings are there', async () => {
    allow(Permission.EditionSync)
    mocks.fetchMine.mockReturnValue(new Promise(() => undefined))
    const wrapper = await mountPage()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(sections(wrapper)).toEqual([])
  })

  it('tells a reader when an admin has turned edition sync off', async () => {
    allow(Permission.EditionSync)
    mocks.fetchMine.mockResolvedValue({ ...MINE, effectiveEnabled: false, disabledReason: 'server_disabled' })
    const wrapper = await mountPage()
    expect(wrapper.get('[data-testid="edition-sync-server-disabled"]').text()).toBe('An admin has turned edition sync off for this server.')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(sections(wrapper)).toEqual([])
  })

  it('shows a failed load with a way to try again, not defaults', async () => {
    allow(Permission.EditionSync)
    mocks.fetchMine.mockRejectedValueOnce(new Error('server down'))
    const wrapper = await mountPage()
    expect(wrapper.get('[role="alert"]').text()).toContain('server down')
    expect(wrapper.find('[data-testid="edition-sync-mine"]').exists()).toBe(false)

    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="edition-sync-mine"]').exists()).toBe(true)
  })
})
