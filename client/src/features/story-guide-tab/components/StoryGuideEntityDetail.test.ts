import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { end, entryGuide } from '../lib/story-guide.test-fixture'
import { buildStoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntityCard from './StoryGuideEntityCard.vue'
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

  it('shows the complete opening with one link per name and evidence inside its sentence’s popover', async () => {
    const [ana, ben] = guide.entities
    const opening = 'Ben relies on Ana. Ana keeps Ben calm.'
    const view = buildStoryGuideView(
      {
        ...guide,
        entities: [
          {
            ...ana,
            lines: [{ through: end(0), text: 'Ana is a locksmith.' }],
            card: {
              v: 1,
              tier: 'full',
              sections: [
                {
                  id: 'intro',
                  label: '',
                  type: 'text',
                  versions: [
                    {
                      through: end(1),
                      text: `${opening} Ana can mend any lock.`,
                      points: [
                        { text: 'Ben relies on Ana.', evidence: [{ text: 'Ben gave Ana the key.', through: end(0) }] },
                        { text: 'Ana keeps Ben calm.', evidence: [{ text: 'Ben asked Ana to stay.', through: end(1) }] },
                        { text: 'Ana can mend any lock.', evidence: [{ text: 'Ana rebuilt the vault lock.', through: end(7) }] },
                      ],
                    },
                  ],
                },
              ],
            },
          },
          ben,
        ],
      },
      { s: 7, placedQuotes: [] },
      'Opening',
    )
    const entity = view.byKey.get('ana')!
    wrapper = mount(StoryGuideEntityDetail, { props: { entity, view }, attachTo: document.body })
    const paragraph = wrapper.get('[data-testid=story-guide-what] p')
    expect(paragraph.text()).toBe(`Ana is a locksmith. ${opening}`)
    expect(paragraph.findAll('[data-testid=story-guide-mention]').map((link) => link.text())).toEqual(['Ben'])
    const buttons = paragraph.findAll('[data-testid=story-guide-fact-info]')
    expect(buttons.map((button) => button.attributes('aria-label'))).toEqual([
      'Where this comes from: Ben relies on Ana.',
      'Where this comes from: Ana keeps Ben calm.',
    ])
    await buttons[1].trigger('click')
    await flushPromises()
    const box = document.querySelector('[data-testid=story-guide-fact-info-box]')!
    expect([...box.querySelectorAll('p')].map((line) => line.textContent)).toEqual(['Ben asked Ana to stay.', view.chapterTitle(1)])

    const preview = mount(StoryGuideEntityCard, { props: { entity, since: view.chapterTitle(0) } })
    expect(preview.text()).toContain(`Ana is a locksmith. ${opening}`)
    expect(preview.text()).not.toContain('Ben asked Ana to stay.')
    preview.unmount()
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
