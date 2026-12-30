import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { EntityView, StoryGuideView } from '../lib/story-guide-view'
import StoryGuideConstellation from './StoryGuideConstellation.vue'

// jsdom lays nothing out, so the map gets a real width; at 0 every fit would be the whole map.
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: ref(820), height: ref(520) }),
}))

let wrapper: VueWrapper | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
})

function entity(key: string): EntityView {
  return { key, name: key, kind: 'character', importance: 2, mentions: 1, firstSeen: 0, lastSeen: null, aliases: [], profiles: [], search: [] }
}

function mountMap(edges: [string, string][], links: [string, string][] = []) {
  const keys = [...new Set([...edges, ...links].flat())]
  const entities = keys.map(entity)
  const byKey = new Map(entities.map((e) => [e.key, e]))
  const view = {
    entities,
    ties: edges.map(([a, b]) => ({ a: byKey.get(a), b: byKey.get(b), quotes: [{ s: 0, end: true }] })),
    links: links.map(([a, b]) => ({ a: byKey.get(a), b: byKey.get(b), score: 1 })),
  } as unknown as StoryGuideView
  wrapper = mount(StoryGuideConstellation, { props: { view, percent: '40%' } })
  return wrapper
}

const scene = () => wrapper!.get('[data-testid=story-guide-map] > g').attributes('transform')

/** Where a star is drawn on screen, in map units at 1x. */
function onScreen(key: string) {
  const [, scale, x, y] = scene()!
    .match(/^scale\((.+)\) translate\((.+) (.+)\)$/)!
    .map(Number)
  const circle = wrapper!.get(`g[aria-label="${key}"] circle`)
  return { x: (Number(circle.attributes('cx')) + x!) * scale!, y: (Number(circle.attributes('cy')) + y!) * scale! }
}

describe('StoryGuideConstellation', () => {
  it('zooms in by a step and back out to the whole map, moving over time', async () => {
    const map = mountMap([['ana', 'ben']])
    expect(scene()).toBe('scale(1) translate(0 0)')
    await map.get('[data-testid=story-guide-zoom-in]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    expect(scene()).toMatch(/^scale\(1\.25\) /)
    await map.get('button[aria-label="Show the whole map"]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    expect(scene()).toBe('scale(1) translate(0 0)')
  })

  it('lights a pick, its ties and one step past them with faint lines, and clears on the empty map', async () => {
    const map = mountMap([
      ['ana', 'ben'],
      ['ben', 'cal'],
      ['dee', 'eve'],
    ])
    await map.get('g[aria-label="ana"]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    expect(map.findAll('[data-testid=story-guide-second-tie]')).toHaveLength(1)
    expect(map.get('g[aria-label="ben"]').attributes('opacity')).toBe('1')
    expect(map.get('g[aria-label="cal"]').attributes('opacity')).toBe('0.7')
    expect(map.get('g[aria-label="dee"]').attributes('opacity')).toBe('0.25')
    expect(map.get('[data-testid=story-guide-map-card]').text()).toContain('ana')

    await map.get('[data-testid=story-guide-map] > rect').trigger('click')
    expect(map.findAll('[data-testid=story-guide-second-tie]')).toHaveLength(0)
    expect(map.get('g[aria-label="dee"]').attributes('opacity')).toBe('1')
  })

  it('shows the picked card up to Now and leaves the facts to the entry', async () => {
    const map = mountMap([['ana', 'ben']])
    const { view } = map.props() as unknown as { view: StoryGuideView }
    Object.assign(view, { chapterTitle: () => 'Chapter 3', mentions: (text: string) => [{ text }] })
    Object.assign(view.entities[0]!, {
      profiles: [{ text: 'Ana is a pilot. Now: Resting. Appearance: Red coat.', s: 3 }],
      card: {
        intro: { text: 'Ana is a pilot. She is patient.', s: 3 },
        hasIntro: true,
        role: 'Harbour pilot of Saltmere',
        sections: [
          { id: 'looks', label: 'Appearance', style: 'list', facts: [{ key: 'l1', name: null, detail: 'Red coat', stage: null, link: null }] },
        ],
        now: { text: 'Resting in the harbour.', s: 3, events: [{ id: 1, text: 'docks the ferry' }], more: 0 },
        texts: [],
      },
    })
    await map.setProps({ view: { ...view } })
    await map.get('g[aria-label="ana"]').trigger('click')
    const card = map.get('[data-testid=story-guide-map-card]')
    expect(card.text()).toContain('Ana is a pilot. She is patient.')
    expect(card.text()).not.toContain('Now: Resting.')
    expect(card.get('[data-testid=story-guide-map-now]').text()).toContain('Resting in the harbour.')
    expect(card.text()).not.toContain('Red coat')
    expect(card.get('[data-testid=story-guide-map-role]').text()).toBe('Harbour pilot of Saltmere')
    expect(card.get('[data-testid=story-guide-map-now]').text()).toContain('Docks the ferry.')
  })

  it('shows opening points in the picked card with evidence buttons in order', async () => {
    const map = mountMap([['ana', 'ben']])
    const { view } = map.props() as unknown as { view: StoryGuideView }
    Object.assign(view, { mentions: (text: string) => [{ text }] })
    view.entities[0].card = {
      intro: {
        text: '',
        s: 1,
        points: [
          { text: 'She guards the lock.' },
          { text: 'Ben relies on her.', info: { fact: 'Ben relies on her.', evidence: [{ text: 'Ben gave her the key.' }] } },
        ],
      },
      hasIntro: true,
      role: null,
      sections: [],
      now: null,
      texts: [],
    }
    await map.setProps({ view: { ...view } })
    await map.get('g[aria-label="ana"]').trigger('click')
    const card = map.get('[data-testid=story-guide-map-card]')
    expect(card.text()).toContain('She guards the lock. Ben relies on her.')
    expect(card.findAll('[data-testid=story-guide-fact-info]').map((button) => button.attributes('aria-label'))).toEqual([
      'Where this comes from: Ben relies on her.',
    ])
  })

  it('shows Often together in the legend only when the guide has links', () => {
    expect(mountMap([['ana', 'ben']]).text()).not.toContain('Often together')
    wrapper!.unmount()
    expect(mountMap([['ana', 'ben']], [['ana', 'cal']]).text()).toContain('Often together')
  })

  it('picks a star from the keyboard after the map was dragged', async () => {
    const map = mountMap([['ana', 'ben']])
    const svg = map.get('[data-testid=story-guide-map]')
    Object.assign(svg.element, { setPointerCapture: vi.fn<(id: number) => void>(), hasPointerCapture: () => true })
    await svg.trigger('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 })
    await svg.trigger('pointermove', { pointerId: 1, clientX: 60, clientY: 60 })
    await svg.trigger('pointerup', { pointerId: 1 })
    await map.get('g[aria-label="ana"]').trigger('keydown', { key: 'Enter' })
    expect(map.get('g[aria-label="ana"]').attributes('aria-pressed')).toBe('true')
  })

  it('clears the pick with Escape from the zoom buttons and disables zoom at its limits', async () => {
    const map = mountMap([['ana', 'ben']])
    expect(map.get('button[aria-label="Zoom out"]').attributes('disabled')).toBeDefined()
    await map.get('g[aria-label="ana"]').trigger('click')
    await map.get('[data-testid=story-guide-zoom-in]').trigger('keydown', { key: 'Escape' })
    expect(map.get('g[aria-label="ana"]').attributes('aria-pressed')).toBe('false')
  })

  it('keeps the view and the pick when the cut moves and the map is rebuilt', async () => {
    const map = mountMap([['ana', 'ben']])
    await map.get('[data-testid=story-guide-zoom-in]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    await map.get('g[aria-label="ana"]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    const before = scene()
    await map.setProps({ view: { ...(map.props() as { view: StoryGuideView }).view }, percent: '41%' })
    await vi.advanceTimersByTimeAsync(400)
    expect(scene()).toBe(before)
    expect(map.get('g[aria-label="ana"]').attributes('aria-pressed')).toBe('true')
  })

  it('keeps the pick where it was on screen when a page turn moves its spot', async () => {
    const map = mountMap([
      ['ana', 'ben'],
      ['ana', 'cal'],
      ['dee', 'eve'],
    ])
    await map.get('g[aria-label="ana"]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    expect(scene()).not.toBe('scale(1) translate(0 0)')
    const before = onScreen('ana')
    const view = (map.props() as { view: StoryGuideView }).view
    const entities = view.entities.map((e) => (e.key === 'ben' ? { ...e, mentions: 5 } : e))
    await map.setProps({ view: { ...view, entities }, percent: '41%' })
    await vi.advanceTimersByTimeAsync(400)
    const after = onScreen('ana')
    expect(after.x).toBeCloseTo(before.x, 5)
    expect(after.y).toBeCloseTo(before.y, 5)
    expect(map.get('g[aria-label="ana"]').attributes('aria-pressed')).toBe('true')
  })

  it('lets a swipe scroll the page at 1x and pan the map once zoomed', async () => {
    const map = mountMap([['ana', 'ben']])
    const svg = () => map.get('[data-testid=story-guide-map]').classes()
    expect(svg()).toContain('touch-pan-y')
    expect(svg()).not.toContain('touch-none')
    await map.get('[data-testid=story-guide-zoom-in]').trigger('click')
    await vi.advanceTimersByTimeAsync(400)
    expect(svg()).toContain('touch-none')
    expect(svg()).not.toContain('touch-pan-y')
  })

  it('lets a pick finish spreading when the map zooms part way through', async () => {
    const ben = () => wrapper!.get('g[aria-label="ben"] circle').attributes('cx')
    mountMap([
      ['ana', 'ben'],
      ['ana', 'cal'],
    ])
    await wrapper!.get('g[aria-label="ana"]').trigger('click')
    await vi.advanceTimersByTimeAsync(600)
    const spread = ben()
    wrapper!.unmount()

    const map = mountMap([
      ['ana', 'ben'],
      ['ana', 'cal'],
    ])
    await map.get('g[aria-label="ana"]').trigger('click')
    await vi.advanceTimersByTimeAsync(100)
    await map.get('[data-testid=story-guide-zoom-in]').trigger('click')
    await vi.advanceTimersByTimeAsync(600)
    expect(ben()).toBe(spread)
  })

  it('names Through a tie in the legend only while a pick draws one', async () => {
    const map = mountMap([
      ['ana', 'ben'],
      ['ben', 'cal'],
    ])
    expect(map.text()).not.toContain('Through a tie')
    await map.get('g[aria-label="ana"]').trigger('click')
    expect(map.text()).toContain('Through a tie')
  })
})
