import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiFeatureId, AiFeatureLimits, AiFeatureState, AiSettings } from '@bookorbit/types'

import * as aiApi from '@/features/ai/api/ai.api'
import AiFeatureRow from '@/features/ai/components/AiFeatureRow.vue'

const FIELD = '[data-testid="ai-feature-server-calls"]'
const REVIEWS = '[data-testid="ai-feature-review-calls"]'
const SAVE = '[data-testid="ai-feature-save"]'

function mountRow(id: AiFeatureId, limits: AiFeatureLimits = {}) {
  const feature: AiFeatureState = {
    id,
    settings: { enabled: false, limits, monthlyBudget: null, buildsPerMonth: null },
    privacy: null,
    missingSlots: [],
  }
  return mount(AiFeatureRow, { props: { feature, open: true, failingSlot: null, month: null, timeZone: 'Europe/Berlin' } })
}

describe('DiscoverAiCallsField', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['the default when nothing is saved', {}, '2000'],
    ['the saved limit', { serverCallsPerDay: 500 }, '500'],
  ])('shows %s', (_label, limits, shown) => {
    const wrapper = mountRow('discover-opinions', limits)
    expect(wrapper.get<HTMLInputElement>(FIELD).element.value).toBe(shown)
    expect(wrapper.text()).toContain('Background AI calls a day')
    expect(wrapper.text()).toContain('Book profiles, web lists and reader threads share it.')
  })

  it('keeps 20 calls for readers’ reviews unless told otherwise, and takes 0', async () => {
    const update = vi.spyOn(aiApi, 'updateFeature').mockResolvedValue({} as AiSettings)
    const wrapper = mountRow('discover-opinions')
    expect(wrapper.get<HTMLInputElement>(REVIEWS).element.value).toBe('20')
    expect(wrapper.text()).toContain('Calls kept for readers’ reviews')
    expect(wrapper.text()).toContain('At the daily limit or more, all other Discover AI calls stop.')
    await wrapper.get(REVIEWS).setValue('0')
    await wrapper.get(SAVE).trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledExactlyOnceWith(
      'discover-opinions',
      expect.objectContaining({ limits: { serverCallsPerDay: 2000, reviewCallsPerDay: 0 } }),
    )
  })

  it('is not on the story guides row', () => {
    const wrapper = mountRow('story-guides')
    expect(wrapper.find('[data-testid="ai-feature-max-words"]').exists()).toBe(true)
    expect(wrapper.find(FIELD).exists()).toBe(false)
    expect(wrapper.find(REVIEWS).exists()).toBe(false)
  })

  it('saves a changed limit', async () => {
    const update = vi.spyOn(aiApi, 'updateFeature').mockResolvedValue({} as AiSettings)
    const wrapper = mountRow('discover-opinions')
    await wrapper.get(FIELD).setValue('750')
    await wrapper.get(SAVE).trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledExactlyOnceWith(
      'discover-opinions',
      expect.objectContaining({ limits: { serverCallsPerDay: 750, reviewCallsPerDay: 20 } }),
    )
  })

  it('refuses a limit out of range', async () => {
    const update = vi.spyOn(aiApi, 'updateFeature').mockResolvedValue({} as AiSettings)
    const wrapper = mountRow('discover-opinions')
    await wrapper.get(FIELD).setValue('49')
    expect(wrapper.text()).toContain('Enter a whole number from 50 to 20,000.')
    expect(wrapper.get(FIELD).attributes('aria-invalid')).toBe('true')
    await wrapper.get(SAVE).trigger('click')
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
  })
})
