import { describe, expect, it } from 'vitest'
import { buildConstellation, CONSTELLATION_HEIGHT, CONSTELLATION_WIDTH } from './constellation'
import {
  clampCamera,
  FIT_MAX_SCALE,
  fitBox,
  lerpCamera,
  MAX_SCALE,
  secondTies,
  SECOND_TIES_MAX,
  SPREAD_GAP,
  spreadWeb,
  starWeb,
  WHOLE_MAP,
  zoomAbout,
} from './constellation-focus'
import type { EntityView, StoryGuideView } from './story-guide-view'

function entity(key: string): EntityView {
  return { key, name: key, kind: 'character', importance: 2, mentions: 1, firstSeen: 0, lastSeen: null, aliases: [], profiles: [], search: [] }
}

function sky(edges: [string, string, number?][], links: [string, string][] = []) {
  const keys = [...new Set([...edges, ...links].flatMap(([a, b]) => [a, b]))]
  const entities = keys.map(entity)
  const byKey = new Map(entities.map((e) => [e.key, e]))
  const ties = edges.map(([a, b, weight = 1]) => ({
    a: byKey.get(a)!,
    b: byKey.get(b)!,
    quotes: Array.from({ length: weight }, () => ({ s: 0, end: true })),
  }))
  return buildConstellation({
    entities,
    ties,
    links: links.map(([a, b]) => ({ a: byKey.get(a)!, b: byKey.get(b)!, score: 1 })),
  } as unknown as StoryGuideView)
}

describe('secondTies', () => {
  it('reaches one tie past the pick, strongest first, at most two per tie, skipping stars already joined', () => {
    const graph = sky(
      [
        ['hero', 'ally', 1],
        ['ally', 'mentor', 3],
        ['ally', 'rival', 2],
        ['ally', 'cook', 1],
        ['ally', 'friend', 5],
      ],
      [['hero', 'friend']],
    )
    expect(secondTies(graph, 'hero').map(({ via, star }) => `${via}>${star}`)).toEqual(['ally>mentor', 'ally>rival'])
  })

  it('lights at most eight stars and none for a star without ties', () => {
    const edges: [string, string, number][] = []
    for (let i = 0; i < 6; i++) {
      edges.push(['hero', `t${i}`, 1], [`t${i}`, `a${i}`, 1], [`t${i}`, `b${i}`, 1])
    }
    const graph = sky(edges, [['lonely', 'hero']])
    expect(secondTies(graph, 'hero')).toHaveLength(SECOND_TIES_MAX)
    expect(secondTies(graph, 'lonely')).toEqual([])
  })

  it('treats a hidden link as no line at all', () => {
    const graph = sky(
      [
        ['hero', 'ally'],
        ['ally', 'friend'],
      ],
      [
        ['hero', 'friend'],
        ['hero', 'stranger'],
      ],
    )
    expect(secondTies(graph, 'hero').map(({ star }) => star)).toEqual([])
    const hidden = starWeb(graph, 'hero', [])
    expect(hidden.second.map(({ star }) => star)).toEqual(['friend'])
    expect([...hidden.lit].sort()).toEqual(['ally', 'friend', 'hero'])
    expect([...hidden.near].sort()).toEqual(['ally', 'hero'])
  })
})

describe('spreadWeb', () => {
  it('keeps the pick home, moves only lit stars, and keeps them apart', () => {
    const graph = sky([
      ['hero', 'a'],
      ['hero', 'b'],
      ['hero', 'c'],
      ['a', 'far'],
      ['d', 'e'],
    ])
    const web = starWeb(graph, 'hero')
    const placed = spreadWeb(graph, web)
    const hero = graph.byKey.get('hero')!

    expect([...placed.keys()].sort()).toEqual(['a', 'b', 'c', 'far', 'hero'])
    expect(placed.get('hero')).toEqual({ x: hero.x, y: hero.y })
    const points = [...placed.values()].map(({ x, y }) => ({ x: x / CONSTELLATION_WIDTH, y: y / CONSTELLATION_HEIGHT }))
    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++)
        expect(Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y)).toBeGreaterThan(SPREAD_GAP - 1e-3)
    expect(spreadWeb(graph, web)).toEqual(placed)
  })
})

describe('camera', () => {
  it('fits a small web no closer than the cap and a lone star no closer than its minimum span', () => {
    const tiny = fitBox({ left: 400, top: 250, right: 404, bottom: 254 }, 820, 0)
    expect(tiny.scale).toBeLessThanOrEqual(FIT_MAX_SCALE)
    expect(tiny.scale).toBeCloseTo(Math.min(FIT_MAX_SCALE, (520 - 56) / 180))
    expect(fitBox({ left: 0, top: 0, right: 820, bottom: 520 }, 820, 0)).toEqual(WHOLE_MAP)
  })

  it('still zooms to a small web on a phone-width map', () => {
    expect(fitBox({ left: 400, top: 250, right: 404, bottom: 254 }, 343, 0).scale).toBeGreaterThan(1.5)
  })

  it('zooms about a point and never shows past the map edge', () => {
    const zoomed = zoomAbout(WHOLE_MAP, 2, { x: 820, y: 520 })
    expect(zoomed).toEqual({ scale: 2, x: 410, y: 260 })
    expect(clampCamera({ scale: 9, x: -50, y: 9999 })).toEqual({ scale: MAX_SCALE, x: 0, y: 520 - 520 / MAX_SCALE })
    expect(zoomAbout(zoomed, 0.1, { x: 0, y: 0 })).toEqual(WHOLE_MAP)
  })

  it('moves from one view to the next without leaving the path ends', () => {
    const to = { scale: 4, x: 100, y: 100 }
    expect(lerpCamera(WHOLE_MAP, to, 0)).toEqual(WHOLE_MAP)
    const end = lerpCamera(WHOLE_MAP, to, 1)
    expect(end.scale).toBeCloseTo(4)
    expect(end.x).toBeCloseTo(100)
    expect(end.y).toBeCloseTo(100)
  })
})
