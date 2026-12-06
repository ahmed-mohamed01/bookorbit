import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { entryGuide } from '../lib/story-guide.test-fixture'
import { buildStoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntityDetail from './StoryGuideEntityDetail.vue'

let wrapper: VueWrapper | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

const guide = entryGuide((n) => `Event ${n} with Ben.`)

describe('StoryGuideEntityDetail', () => {
  it('renders the Who card, aliases and timeline without a dialog', async () => {
    const view = buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening')
    const entity = view.byKey.get('ana')!
    wrapper = mount(StoryGuideEntityDetail, { props: { entity, view }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.attributes('data-testid')).toBe('story-guide-entity-detail')
    expect(wrapper.find('[data-testid=story-guide-what]').text()).toContain('Who they are')
    for (const alias of entity.aliases) expect(wrapper.text()).toContain(alias.name)
    expect(wrapper.findAll('[data-testid=story-guide-in-story-list] > div')).toHaveLength(6)
    expect(document.body.querySelector('[role=dialog]')).toBeNull()
    await wrapper.find('[data-testid=story-guide-mention]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['ben']])
  })

  it('opens the other side of a tie from the Ties tab', async () => {
    const view = buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening')
    wrapper = mount(StoryGuideEntityDetail, { props: { entity: view.byKey.get('ana')!, view }, attachTo: document.body })
    await flushPromises()
    await wrapper.find('[data-testid=story-guide-tab-ties]').trigger('mousedown', { button: 0 })
    await flushPromises()
    const ties = wrapper.find('[data-testid=story-guide-ties]')
    expect(ties.attributes('hidden')).toBeUndefined()
    const tie = ties.findAll('button').find((button) => button.text().includes('friend of'))!
    await tie.trigger('click')
    expect(wrapper.emitted('open')).toEqual([['ben']])
  })
})
