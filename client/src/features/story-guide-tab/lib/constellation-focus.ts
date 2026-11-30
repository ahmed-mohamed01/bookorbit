import { CONSTELLATION_HEIGHT, CONSTELLATION_WIDTH, strongestFirst, type Constellation, type ConstellationEdge } from './constellation'

export interface MapPoint {
  x: number
  y: number
}

/** Onward ties kept per tie of the picked star. */
const SECOND_TIES_PER_TIE = 2
/** New stars a pick may light through its ties, so a busy one does not light half the map. */
export const SECOND_TIES_MAX = 8
/** How far from a picked star its ties fan out, as a share of the map. */
const FAN_RADIUS = 0.28
/** Stars one tie further sit this much beyond the tie they come through, this many radians apart. */
const FAN_STEP = 0.16
const FAN_SPREAD = 0.35
/** How far apart, as a share of the map, a picked web's stars are pushed. */
export const SPREAD_GAP = 0.11
const SPREAD_EDGE = 0.03
const SPREAD_ROUNDS = 80

/** Zooming to fit a picked web stops here, so one star is not blown up; pinch, wheel and buttons go to MAX_SCALE. */
export const FIT_MAX_SCALE = 4
export const MAX_SCALE = 6
const FIT_PADDING = 28
/** A web smaller than this, in screen pixels, is fitted as if this big, so a lone star keeps some map around it. A small map uses half its room instead. */
const FIT_MIN_SPAN = 180

const keyOf = (edge: ConstellationEdge, from: string) => (edge.a.entity.key === from ? edge.b.entity.key : edge.a.entity.key)
export const touches = (edge: ConstellationEdge, key: string) => edge.a.entity.key === key || edge.b.entity.key === key

export interface SecondTie {
  key: string
  /** The star tied to the pick that this one is reached through. */
  via: string
  /** The star one tie further. */
  star: string
  weight: number
}

/**
 * One step past the ties of `key`: per tied star, its strongest ties to stars the pick is not joined to, one per new
 * star. `links` are the co-mention lines on show; a star joined only by a hidden link counts as not joined.
 */
export function secondTies(graph: Constellation, key: string, links: ConstellationEdge[] = graph.links): SecondTie[] {
  const direct = graph.ties.filter((edge) => touches(edge, key)).map((edge) => keyOf(edge, key))
  if (!direct.length) return []
  const joined = new Set([key, ...[...graph.ties, ...links].filter((edge) => touches(edge, key)).map((edge) => keyOf(edge, key))])
  const found: SecondTie[] = []
  for (const via of direct) {
    const onward = graph.ties.filter((edge) => touches(edge, via) && !joined.has(keyOf(edge, via))).sort(strongestFirst)
    for (const edge of onward.slice(0, SECOND_TIES_PER_TIE)) found.push({ key: edge.key, via, star: keyOf(edge, via), weight: edge.weight })
  }
  const seen = new Set<string>()
  return found
    .sort(strongestFirst)
    .filter(({ star }) => !seen.has(star) && seen.add(star))
    .slice(0, SECOND_TIES_MAX)
}

/** The stars a pick lights: itself, everything tied or linked to it by a line on show, and its second ties. */
export function litStars(graph: Constellation, key: string, second: SecondTie[], links: ConstellationEdge[] = graph.links) {
  const lit = new Set([key])
  for (const edge of [...graph.ties, ...links]) if (touches(edge, key)) lit.add(keyOf(edge, key))
  for (const { star } of second) lit.add(star)
  return lit
}

/** A picked star with what it lights: `near` is the pick and its direct ties and links, `lit` adds the second ties. */
export interface StarWeb {
  centre: string
  second: SecondTie[]
  near: Set<string>
  lit: Set<string>
}

export function starWeb(graph: Constellation, centre: string, links: ConstellationEdge[] = graph.links): StarWeb {
  const second = secondTies(graph, centre, links)
  return { centre, second, near: litStars(graph, centre, [], links), lit: litStars(graph, centre, second, links) }
}

/**
 * Where the lit stars go while `centre` is picked, in map units. Its ties fan out evenly on a ring around it in the
 * order they already lie; a second-tie star sits beyond the tie it comes through. Then stars closer than the gap are
 * pushed apart. The centre and unlit stars stay home, and the same pick always spreads the same way.
 */
export function spreadWeb(graph: Constellation, { centre, second, lit }: StarWeb): Map<string, MapPoint> {
  const via = new Map(second.map(({ star, via: through }) => [star, through]))
  const home = graph.byKey.get(centre)
  const keys = graph.stars.map((star) => star.entity.key).filter((key) => lit.has(key))
  const unit = (key: string) => {
    const star = graph.byKey.get(key)!
    return { x: star.x / CONSTELLATION_WIDTH, y: star.y / CONSTELLATION_HEIGHT }
  }
  const clamp = (value: number) => Math.min(1 - SPREAD_EDGE, Math.max(SPREAD_EDGE, value))
  const place = new Map<string, MapPoint>()
  if (home) {
    const origin = unit(centre)
    const angleOf = (key: string) => {
      const point = unit(key)
      return Math.atan2(point.y - origin.y, point.x - origin.x)
    }
    const ring = keys.filter((key) => key !== centre && !via.has(key)).sort((a, b) => angleOf(a) - angleOf(b))
    const angles = new Map<string, number>()
    ring.forEach((key, index) => {
      const angle = angleOf(ring[0]!) + (2 * Math.PI * index) / ring.length
      angles.set(key, angle)
      place.set(key, { x: clamp(origin.x + FAN_RADIUS * Math.cos(angle)), y: clamp(origin.y + FAN_RADIUS * Math.sin(angle)) })
    })
    const onward = new Map<string, string[]>()
    for (const key of keys) {
      const through = via.get(key)
      if (through !== undefined && angles.has(through)) onward.set(through, [...(onward.get(through) ?? []), key])
    }
    for (const [through, outer] of onward) {
      outer.forEach((key, index) => {
        const angle = angles.get(through)! + (index - (outer.length - 1) / 2) * FAN_SPREAD
        const radius = FAN_RADIUS + FAN_STEP
        place.set(key, { x: clamp(origin.x + radius * Math.cos(angle)), y: clamp(origin.y + radius * Math.sin(angle)) })
      })
    }
  }
  const points = keys.map((key) => (key === centre ? unit(key) : (place.get(key) ?? unit(key))))
  for (let round = 0; round < SPREAD_ROUNDS; round++) {
    let moved = false
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]!
        const b = points[j]!
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distance = Math.hypot(dx, dy)
        if (distance >= SPREAD_GAP) continue
        moved = true
        if (distance < 1e-6) {
          const angle = (i * 7 + j * 13) * 0.7
          dx = Math.cos(angle)
          dy = Math.sin(angle)
          distance = 0
        } else {
          dx /= distance
          dy /= distance
        }
        const push = SPREAD_GAP - distance
        const shareA = keys[i] === centre ? 0 : keys[j] === centre ? 1 : 0.5
        const shareB = keys[j] === centre ? 0 : keys[i] === centre ? 1 : 0.5
        points[i] = { x: clamp(a.x - dx * push * shareA), y: clamp(a.y - dy * push * shareA) }
        points[j] = { x: clamp(b.x + dx * push * shareB), y: clamp(b.y + dy * push * shareB) }
      }
    }
    if (!moved) break
  }
  return new Map(
    keys.map((key, index) => {
      const point = key === centre ? unit(key) : points[index]!
      return [key, { x: point.x * CONSTELLATION_WIDTH, y: point.y * CONSTELLATION_HEIGHT }]
    }),
  )
}

export function webBox(graph: Constellation, placed: Map<string, MapPoint>): Box {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const [key, point] of placed) {
    const radius = graph.byKey.get(key)?.radius ?? 0
    box.left = Math.min(box.left, point.x - radius)
    box.top = Math.min(box.top, point.y - radius)
    box.right = Math.max(box.right, point.x + radius)
    box.bottom = Math.max(box.bottom, point.y + radius)
  }
  return box
}

/** A view of the map: map point (x, y) shows at screen ((x - x0) * scale, (y - y0) * scale), in map units at 1x. */
export interface Camera {
  scale: number
  x: number
  y: number
}

export const WHOLE_MAP: Camera = { scale: 1, x: 0, y: 0 }

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * The camera that shows `box` (map units) as large as it fits, centred, between 1x and FIT_MAX_SCALE. `pixels` is the
 * map's drawn width; padding, the minimum span and `labelRoom` (kept right of the stars for names) are screen pixels.
 */
export function fitBox(box: Box, pixels: number, labelRoom: number): Camera {
  if (pixels <= 0) return WHOLE_MAP
  const perUnit = pixels / CONSTELLATION_WIDTH
  const width = CONSTELLATION_WIDTH - (2 * FIT_PADDING + labelRoom) / perUnit
  const height = CONSTELLATION_HEIGHT - (2 * FIT_PADDING) / perUnit
  const minSpan = Math.min(FIT_MIN_SPAN / perUnit, Math.min(width, height) / 2)
  const scale = Math.min(
    FIT_MAX_SCALE,
    Math.max(1, Math.min(width / Math.max(box.right - box.left, minSpan), height / Math.max(box.bottom - box.top, minSpan))),
  )
  if (scale <= 1) return WHOLE_MAP
  const centreX = (box.left + box.right) / 2 + labelRoom / perUnit / scale / 2
  const centreY = (box.top + box.bottom) / 2
  return clampCamera({ scale, x: centreX - CONSTELLATION_WIDTH / scale / 2, y: centreY - CONSTELLATION_HEIGHT / scale / 2 })
}

export function clampCamera(camera: Camera): Camera {
  const scale = Math.min(MAX_SCALE, Math.max(1, camera.scale))
  const maxX = CONSTELLATION_WIDTH - CONSTELLATION_WIDTH / scale
  const maxY = CONSTELLATION_HEIGHT - CONSTELLATION_HEIGHT / scale
  return { scale, x: Math.min(maxX, Math.max(0, camera.x)), y: Math.min(maxY, Math.max(0, camera.y)) }
}

/** Pans by how far a star moved, so it stays where it was on screen at the same zoom. */
export function followMove(camera: Camera, from: MapPoint, to: MapPoint): Camera {
  return clampCamera({ ...camera, x: camera.x + (to.x - from.x), y: camera.y + (to.y - from.y) })
}

/** Zooms by `factor` about a map point, keeping that point where it is on screen. */
export function zoomAbout(camera: Camera, factor: number, at: MapPoint): Camera {
  const scale = Math.min(MAX_SCALE, Math.max(1, camera.scale * factor))
  const ratio = camera.scale / scale
  return clampCamera({ scale, x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio })
}

export function viewCentre(camera: Camera): MapPoint {
  return { x: camera.x + CONSTELLATION_WIDTH / camera.scale / 2, y: camera.y + CONSTELLATION_HEIGHT / camera.scale / 2 }
}

export function lerpCamera(from: Camera, to: Camera, t: number): Camera {
  // Interpolating the view's centre, not its corner, keeps a zoom from swinging sideways.
  const a = viewCentre(from)
  const b = viewCentre(to)
  const scale = from.scale * Math.pow(to.scale / from.scale, t)
  return { scale, x: a.x + (b.x - a.x) * t - CONSTELLATION_WIDTH / scale / 2, y: a.y + (b.y - a.y) * t - CONSTELLATION_HEIGHT / scale / 2 }
}

export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)
