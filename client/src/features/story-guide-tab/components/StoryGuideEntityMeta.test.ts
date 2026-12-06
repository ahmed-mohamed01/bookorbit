import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { entryGuide } from '../lib/story-guide.test-fixture'
import { buildStoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntityMeta from './StoryGuideEntityMeta.vue'

describe('StoryGuideEntityMeta', () => {
  it('shows the kind, importance and first chapter', () => {
    const view = buildStoryGuideView(entryGuide(), { s: 7, placedQuotes: [] }, 'Opening')
    const entity = view.byKey.get('ana')!
    const wrapper = mount(StoryGuideEntityMeta, { props: { entity, view } })
    expect(wrapper.findAll('span').map((span) => span.text())).toEqual(['Character', 'Main', `Since ${view.chapterTitle(entity.firstSeen)}`])
    wrapper.unmount()
  })
})
