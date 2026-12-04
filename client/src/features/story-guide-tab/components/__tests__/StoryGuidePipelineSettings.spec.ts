import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import StoryGuidePipelineSettings from '../StoryGuidePipelineSettings.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const endpoint = '/api/v1/app-settings/story-guide'

describe('StoryGuidePipelineSettings', () => {
  afterEach(() => vi.resetAllMocks())

  it.each(['plus', 'upstream'] as const)('displays the saved %s position', async (pipeline) => {
    vi.mocked(api).mockResolvedValueOnce(Response.json({ pipeline, cards: true }))
    const wrapper = mount(StoryGuidePipelineSettings)
    await flushPromises()

    expect(api).toHaveBeenCalledWith(endpoint, undefined)
    expect(wrapper.text()).toContain('Use Story Guide Plus')
    expect(wrapper.text()).toContain('Character cards')
    const [plus, cards] = wrapper.findAll('[role="switch"]')
    expect(plus?.attributes('aria-checked')).toBe(String(pipeline === 'plus'))
    expect(cards?.attributes('aria-checked')).toBe('true')
    expect(cards?.element.hasAttribute('disabled')).toBe(pipeline === 'upstream')
    wrapper.unmount()
  })

  it('saves both fields when switching to upstream or changing the cards preference', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ pipeline: 'plus', cards: true }))
      .mockResolvedValueOnce(Response.json({ pipeline: 'plus', cards: false }))
      .mockResolvedValueOnce(Response.json({ pipeline: 'upstream', cards: false }))
    const wrapper = mount(StoryGuidePipelineSettings)
    await flushPromises()

    const plus = wrapper.get('[aria-labelledby="story-guide-plus-setting"]')
    const cards = wrapper.get('[aria-labelledby="story-guide-cards-setting"]')
    await cards.trigger('click')
    await flushPromises()
    expect(api).toHaveBeenLastCalledWith(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pipeline: 'plus', cards: false }),
    })

    await plus.trigger('click')
    await flushPromises()
    expect(api).toHaveBeenLastCalledWith(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pipeline: 'upstream', cards: false }),
    })
    expect(plus.attributes('aria-checked')).toBe('false')
    expect(cards.element.hasAttribute('disabled')).toBe(true)
    wrapper.unmount()
  })

  it('keeps the stored selection and shows an error when saving fails', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ pipeline: 'plus', cards: true }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    const wrapper = mount(StoryGuidePipelineSettings)
    await flushPromises()

    const plus = wrapper.get('[aria-labelledby="story-guide-plus-setting"]')
    await plus.trigger('click')
    await flushPromises()
    expect(plus.attributes('aria-checked')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toContain('could not be saved')
    wrapper.unmount()
  })
})
