import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, type RouteLocationRaw } from 'vue-router'
import type { ForkStoryGuidePayload } from '@bookorbit/types'
import { provideStoryGuidePlaceOpener, useStoryGuidePlaceOpener } from '../composables/useStoryGuidePeek'
import { end, guideFixture, quote } from '../lib/story-guide.test-fixture'
import { buildStoryGuideView, type StoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntityCard from './StoryGuideEntityCard.vue'
import StoryGuideFactPlace from './StoryGuideFactPlace.vue'
import StoryGuideReaderPanel from './StoryGuideReaderPanel.vue'

let wrapper: VueWrapper | undefined

afterEach(() => {
  vi.restoreAllMocks()
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

const sections = Array.from({ length: 8 }, (_, s) => ({ s, title: `Chapter ${s + 1}: Part`, chars: 100, h: 'h' }))
const guide: ForkStoryGuidePayload = {
  ...guideFixture,
  sections,
  entities: [{ ...guideFixture.entities[0]!, joins: [] }, ...guideFixture.entities.slice(1)],
  chronicle: {
    ...guideFixture.chronicle!,
    entities: {
      ana: {
        about: [],
        timeline: Array.from({ length: 3 }, (_, s) => ({ note: `Event ${s + 1} with Ben.`, at: quote(s, `q${s}`), through: end(s), chapter: null })),
      },
    },
  },
}

const view = buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening')

function mountPanel(props: Partial<{ view: StoryGuideView | null; loading: boolean; error: boolean; fileId: number }> = {}, stubs = {}) {
  wrapper = mount(StoryGuideReaderPanel, {
    props: { view, bookId: 1, fileId: 7, guideFileId: 7, loading: false, error: false, ...props },
    attachTo: document.body,
    global: { stubs: { RouterLink: true, ...stubs } },
  })
  return wrapper
}

function cardKeys(panel: VueWrapper) {
  return panel.findAllComponents(StoryGuideEntityCard).map((card) => card.props('entity').key)
}

async function openCard(panel: VueWrapper, key: string) {
  const card = panel.findAllComponents(StoryGuideEntityCard).find((candidate) => candidate.props('entity').key === key)!
  await card.trigger('click')
  await flushPromises()
}

describe('StoryGuideReaderPanel', () => {
  it('opens an entry from the list and goes back through history', async () => {
    const panel = mountPanel()
    expect(panel.find('h2').text()).toBe('Story Guide')
    await panel.find('input[type=search]').setValue('a')
    await openCard(panel, 'ana')
    expect(panel.find('h2').text()).toBe(view.byKey.get('ana')!.name)
    expect(panel.find('[data-testid=story-guide-entity-detail]').exists()).toBe(true)
    expect(panel.find('input[type=search]').isVisible()).toBe(false)

    await panel.find('[data-testid=story-guide-mention]').trigger('click')
    await flushPromises()
    expect(panel.find('h2').text()).toBe('Ben')

    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    expect(panel.find('h2').text()).toBe(view.byKey.get('ana')!.name)

    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    expect(panel.find('h2').text()).toBe('Story Guide')
    expect((panel.find('input[type=search]').element as HTMLInputElement).value).toBe('a')
    expect(cardKeys(panel)).toEqual(['ana'])
  })

  it('filters by group and search', async () => {
    const panel = mountPanel()
    expect(cardKeys(panel).sort()).toEqual(['ana', 'ben'])
    const groups = panel.findAll('[data-testid=story-guide-reader-groups] button')
    expect(groups.map((button) => button.text())).toEqual(['People 2', 'Places 1', 'Terms 1'])

    await groups[1]!.trigger('click')
    expect(cardKeys(panel)).toEqual(['gate'])
    expect(groups[1]!.attributes('aria-pressed')).toBe('true')

    await groups[0]!.trigger('click')
    await panel.find('input[type=search]').setValue('ben')
    expect(cardKeys(panel)).toEqual(['ben'])
    expect(panel.findAll('[data-testid=story-guide-reader-groups] button').map((button) => button.text())).toEqual([
      'People 1',
      'Places 0',
      'Terms 0',
    ])

    await panel.find('input[type=search]').setValue('nobody')
    expect(cardKeys(panel)).toEqual([])
    expect(panel.text()).toContain('No names match.')
  })

  it('shows 40 entries at a time', async () => {
    const many: ForkStoryGuidePayload = {
      ...guide,
      entities: Array.from({ length: 45 }, (_, i) => ({
        key: `p${i}`,
        name: `Person ${i}`,
        kind: 'character' as const,
        names: [{ text: `Person ${i}`, at: end(0) }],
        joins: [],
        lines: [],
        fixed: false,
      })),
      ties: [],
      links: [],
      chronicle: { ...guide.chronicle!, entities: {} },
    }
    const panel = mountPanel({ view: buildStoryGuideView(many, { s: 7, placedQuotes: [] }, 'Opening') })
    expect(cardKeys(panel)).toHaveLength(40)
    await panel.find('[data-testid=story-guide-reader-more]').trigger('click')
    expect(cardKeys(panel)).toHaveLength(45)
    expect(panel.find('[data-testid=story-guide-reader-more]').exists()).toBe(false)
  })

  it('jumps in the reader for a place in the open file', async () => {
    let opener: ((to: RouteLocationRaw) => boolean) | null = null
    const Probe = defineComponent({
      setup() {
        opener = useStoryGuidePlaceOpener()
        return () => null
      },
    })
    const panel = mountPanel({}, { StoryGuideEntityCard: Probe })
    expect(opener).not.toBeNull()

    expect(opener!({ name: 'reader', params: { bookId: 1, fileId: 7 }, query: { cfi: 'epubcfi(/6/4)' } })).toBe(true)
    expect(panel.emitted('jump')).toEqual([['epubcfi(/6/4)']])

    expect(opener!({ name: 'reader', params: { bookId: 1, fileId: 8 }, query: { cfi: 'epubcfi(/6/4)' } })).toBe(false)
    expect(opener!({ name: 'reader', params: { bookId: 1, fileId: '7' }, query: {} })).toBe(false)
    expect(opener!('/read/1/7')).toBe(false)
    expect(panel.emitted('jump')).toHaveLength(1)
  })

  it('drops to the list when the open entry leaves the view', async () => {
    const panel = mountPanel()
    await openCard(panel, 'ana')
    expect(panel.find('h2').text()).toBe(view.byKey.get('ana')!.name)
    await panel.setProps({ view: buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening') })
    expect(panel.find('h2').text()).toBe(view.byKey.get('ana')!.name)
    await panel.setProps({ view: buildStoryGuideView(guide, null, 'Opening') })
    expect(panel.find('h2').text()).toBe('Story Guide')
    expect(panel.find('input[type=search]').isVisible()).toBe(true)
  })

  it('drops a deeper entry that leaves the view and keeps its parent', async () => {
    const panel = mountPanel()
    await openCard(panel, 'ana')
    await panel.find('[data-testid=story-guide-mention]').trigger('click')
    await flushPromises()
    expect(panel.find('h2').text()).toBe('Ben')
    const earlier = buildStoryGuideView(guide, { s: 1, placedQuotes: [] }, 'Opening')
    expect(earlier.byKey.has('ana')).toBe(true)
    expect(earlier.byKey.has('ben')).toBe(false)
    await panel.setProps({ view: earlier })
    expect(panel.find('h2').text()).toBe(earlier.byKey.get('ana')!.name)
    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    expect(panel.find('h2').text()).toBe('Story Guide')
  })

  it('keeps the list scroll position across an entry and Back', async () => {
    const panel = mountPanel()
    const list = panel.find('[data-testid=story-guide-reader-list]').element as HTMLElement
    list.scrollTop = 120
    await openCard(panel, 'ana')
    expect(panel.find('[data-testid=story-guide-reader-list]').isVisible()).toBe(false)
    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    const after = panel.find('[data-testid=story-guide-reader-list]').element as HTMLElement
    expect(after).toBe(list)
    expect(after.scrollTop).toBe(120)
  })

  it('shows loading and a retry when there is no view yet', async () => {
    const panel = mountPanel({ view: null, loading: true })
    expect(panel.find('[role=status]').exists()).toBe(true)
    expect(panel.find('input[type=search]').exists()).toBe(false)

    await panel.setProps({ loading: false, error: true })
    expect(panel.text()).toContain('The story guide could not load.')
    await panel.find('[data-testid=story-guide-reader-retry]').trigger('click')
    expect(panel.emitted('retry')).toHaveLength(1)
  })

  it('shows the loading line whenever there is no view and no error', () => {
    const panel = mountPanel({ view: null, loading: false })
    expect(panel.find('[role=status]').text()).toBe('Loading the story guide')
    expect(panel.find('[data-testid=story-guide-reader-updating]').exists()).toBe(false)
  })

  it('marks the shown cut as updating while a refresh loads', async () => {
    const panel = mountPanel()
    expect(panel.find('[data-testid=story-guide-reader-updating]').exists()).toBe(false)
    await panel.setProps({ loading: true })
    const busy = panel.find('[data-testid=story-guide-reader-updating]')
    expect(busy.attributes('role')).toBe('status')
    expect(busy.attributes('aria-label')).toBe('Updating')
    expect(panel.find('input[type=search]').exists()).toBe(true)
  })

  it('moves focus into the drawer on open', async () => {
    const panel = mountPanel()
    await flushPromises()
    expect(document.activeElement).toBe(panel.find('input[type=search]').element)
  })

  it('focuses Back on an entry and the opened card on the way back to the list', async () => {
    const panel = mountPanel()
    await flushPromises()
    await openCard(panel, 'ana')
    const back = () => panel.find('[data-testid=story-guide-reader-back]').element
    expect(document.activeElement).toBe(back())

    await panel.find('[data-testid=story-guide-mention]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(back())

    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(back())

    await panel.find('[data-testid=story-guide-reader-back]').trigger('click')
    await flushPromises()
    const card = panel.findAllComponents(StoryGuideEntityCard).find((candidate) => candidate.props('entity').key === 'ana')!
    expect(document.activeElement).toBe(card.element)
  })

  it('keeps Tab inside the drawer and the scrim out of the tab order', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const panel = mountPanel()
    await flushPromises()
    expect(panel.find('[data-testid=story-guide-reader-scrim]').attributes('tabindex')).toBe('-1')
    const close = panel.find('[data-testid=story-guide-reader-close]').element as HTMLElement
    close.focus()
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    close.dispatchEvent(shiftTab)
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).not.toBe(close)
    expect(panel.find('section').element.contains(document.activeElement)).toBe(true)
  })

  it('leaves Escape and Tab to an open evidence box, and takes them back once it closes', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const [ana, ...others] = guide.entities
    const evidence = [0, 1].map((s) => ({ text: `Proof ${s}.`, through: end(s) }))
    const opening = { through: end(1), text: 'Ana keeps watch.', points: [{ text: 'Ana keeps watch.', evidence }] }
    const card = { v: 1 as const, tier: 'full' as const, sections: [{ id: 'intro' as const, label: '', type: 'text' as const, versions: [opening] }] }
    const panel = mountPanel({
      view: buildStoryGuideView({ ...guide, entities: [{ ...ana!, card }, ...others] }, { s: 7, placedQuotes: [] }, 'Opening'),
    })
    await openCard(panel, 'ana')
    await panel.find('[data-testid=story-guide-what] [data-testid=story-guide-fact-info]').trigger('click')
    await flushPromises()
    const box = () => document.querySelector<HTMLElement>('[data-testid=story-guide-fact-info-box]')
    const press = async (key: string, from: Element) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      from.dispatchEvent(event)
      await flushPromises()
      return event
    }
    expect(box()).not.toBeNull()
    const focused = document.activeElement
    await press('Tab', box()!)
    expect(document.activeElement).toBe(focused)
    await press('Escape', box()!)
    expect(box()).toBeNull()
    expect(panel.emitted('close')).toBeUndefined()
    expect(panel.find('h2').text()).toBe(view.byKey.get('ana')!.name)
    await press('Escape', document.body)
    expect(panel.emitted('close')).toHaveLength(1)
  })

  it('closes from the header and the scrim', async () => {
    const panel = mountPanel()
    await panel.find('[data-testid=story-guide-reader-close]').trigger('click')
    await panel.find('[data-testid=story-guide-reader-scrim]').trigger('click')
    expect(panel.emitted('close')).toHaveLength(2)
  })
})

describe('StoryGuideFactPlace with a place opener', () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/read/:bookId/:fileId', name: 'reader', component: { render: () => null } },
    ],
  })
  const to = { name: 'reader', params: { bookId: 1, fileId: 7 }, query: { cfi: 'epubcfi(/6/4)' } }

  async function clickPlace(opens: boolean) {
    await router.push('/')
    const open = vi.fn<() => boolean>(() => opens)
    const Host = defineComponent({
      setup() {
        provideStoryGuidePlaceOpener(open)
        return () => h(StoryGuideFactPlace, { place: { label: 'Chapter 3' }, to })
      },
    })
    wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } })
    await wrapper.find('[data-testid=story-guide-fact-place-link]').trigger('click')
    await flushPromises()
    return open
  }

  it('stays put when the opener handles the place', async () => {
    const open = await clickPlace(true)
    expect(open).toHaveBeenCalledWith(to)
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('labels the place as a jump in the reader', async () => {
    await clickPlace(true)
    expect(wrapper!.find('[data-testid=story-guide-fact-place-link]').attributes('aria-label')).toBe('Go to Chapter 3 in the reader')
  })

  it('keeps the peek label without an opener', async () => {
    await router.push('/')
    wrapper = mount(StoryGuideFactPlace, { props: { place: { label: 'Chapter 3' }, to }, global: { plugins: [router] } })
    expect(wrapper.find('[data-testid=story-guide-fact-place-link]').attributes('aria-label')).toBe('Peek at Chapter 3 in the reader')
  })

  it('follows the link when the opener declines', async () => {
    const open = await clickPlace(false)
    expect(open).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.path).toBe('/read/1/7')
  })
})
