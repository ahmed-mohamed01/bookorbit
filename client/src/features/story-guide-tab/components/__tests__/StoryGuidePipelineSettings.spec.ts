import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import StoryGuidePipelineSettings from '../StoryGuidePipelineSettings.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const endpoint = '/api/v1/app-settings/story-guide'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn<(message: string) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}))
vi.mock('vue-sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

async function mountPage() {
  const wrapper = mount(StoryGuidePipelineSettings)
  await flushPromises()
  return wrapper
}

async function save(wrapper: Awaited<ReturnType<typeof mountPage>>) {
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'Save Story guide')!
    .trigger('click')
  await flushPromises()
}

enableAutoUnmount(afterEach)

describe('StoryGuidePipelineSettings', () => {
  afterEach(() => vi.resetAllMocks())

  it.each(['plus', 'upstream'] as const)('shows the saved %s guide, with the cards only for Plus', async (pipeline) => {
    vi.mocked(api).mockResolvedValueOnce(Response.json({ pipeline, cards: true }))
    const wrapper = await mountPage()

    expect(api).toHaveBeenCalledWith(endpoint, undefined)
    expect(wrapper.get(`#story-guide-${pipeline}`).attributes('aria-checked')).toBe('true')
    expect(wrapper.find('#story-guide-cards').exists()).toBe(pipeline === 'plus')
    expect(wrapper.text().includes('Choose Story Guide Plus to set this.')).toBe(pipeline === 'upstream')
  })

  it('saves both choices together, and only on Save', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ pipeline: 'plus', cards: true }))
      .mockResolvedValueOnce(Response.json({ pipeline: 'upstream', cards: false }))
    const wrapper = await mountPage()

    await wrapper.get('#story-guide-cards').trigger('click')
    await wrapper.get('#story-guide-upstream').trigger('click')
    expect(api).toHaveBeenCalledTimes(1)
    await save(wrapper)

    expect(api).toHaveBeenLastCalledWith(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pipeline: 'upstream', cards: false }),
    })
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('No unsaved changes')
  })

  it('keeps the choice unsaved and says so when saving fails', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ pipeline: 'plus', cards: true }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    const wrapper = await mountPage()
    await wrapper.get('#story-guide-upstream').trigger('click')
    await save(wrapper)

    expect(toastError.mock.calls[0]![0]).toContain('could not be saved')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(wrapper.get('#story-guide-upstream').attributes('aria-checked')).toBe('true')
    expect(wrapper.text()).not.toContain('No unsaved changes')
  })
})
