import { CONSTELLATION_HEIGHT, CONSTELLATION_WIDTH } from './constellation'
import type { Box, Camera } from './constellation-focus'

/** Name sizes in screen pixels; names are not measured, so their width is estimated from their length. */
export const LABEL_SIZE = 13
const GLYPH_WIDTH = 0.58
const LINE_HEIGHT = 1.2
const STAR_GAP = 5
const BASELINE = 4
const LABEL_ROOM_MAX = 150
/** Past this share of the view's width a name goes left of its star. */
const FLIP_X = 0.75
/** Screen pixels taken by the zoom buttons at the map's right edge. */
const CONTROLS_WIDTH = 44

function nameWidth(name: string) {
  return name.length * LABEL_SIZE * GLYPH_WIDTH
}

/** Screen room a fitted web keeps right of it, so its longest name is not cut off. */
export function labelRoom(names: Iterable<string>, pixels: number) {
  let longest = 0
  for (const name of names) longest = Math.max(longest, nameWidth(name))
  return Math.min(LABEL_ROOM_MAX, pixels * 0.3, longest + 16)
}

export interface LabelRect extends Box {
  key: string
}

/** Keeps rects in the given order of rank, leaving out any that would overlap one already kept. */
export function keepApart(rects: LabelRect[]): Set<string> {
  const kept: LabelRect[] = []
  for (const rect of rects) {
    if (kept.some((other) => rect.left < other.right && other.left < rect.right && rect.top < other.bottom && other.top < rect.bottom)) continue
    kept.push(rect)
  }
  return new Set(kept.map(({ key }) => key))
}

/** A star to name, in map units: where it is drawn and its drawn radius. */
export interface LabelStar {
  key: string
  name: string
  x: number
  y: number
  radius: number
}

export interface PlacedLabel {
  x: number
  y: number
  anchor: 'start' | 'end'
}

/**
 * Names for `stars`, given in rank order. `units` is map units per screen pixel at the camera's zoom. A name goes
 * left of its star near the view's right edge or where it would run under the zoom buttons, unless the left side cuts
 * off more of it. A name that would overlap one placed before it is left out, and so is one the view's edge would cut,
 * except the name of `keep`.
 */
export function placeLabels(stars: LabelStar[], camera: Camera, units: number, keep: string | null): Map<string, PlacedLabel> {
  const toScreen = (x: number) => (x - camera.x) * camera.scale
  const controls = CONSTELLATION_WIDTH - CONTROLS_WIDTH * units * camera.scale
  const view = {
    left: camera.x,
    top: camera.y,
    right: camera.x + CONSTELLATION_WIDTH / camera.scale,
    bottom: camera.y + CONSTELLATION_HEIGHT / camera.scale,
  }
  const height = LABEL_SIZE * LINE_HEIGHT * units
  const placed = new Map<string, PlacedLabel>()
  const rects: LabelRect[] = []
  for (const star of stars) {
    const gap = star.radius + STAR_GAP * units
    const width = nameWidth(star.name) * units
    const pastRight = toScreen(star.x + gap + width) - controls
    const pastLeft = -toScreen(star.x - gap - width)
    const left = (toScreen(star.x) > FLIP_X * CONSTELLATION_WIDTH || pastRight > 0) && (pastLeft <= 0 || pastRight > pastLeft)
    const start = left ? star.x - gap - width : star.x + gap
    const rect = { key: star.key, left: start, right: start + width, top: star.y - height / 2, bottom: star.y + height / 2 }
    const inView = rect.left >= view.left && rect.right <= view.right && rect.top >= view.top && rect.bottom <= view.bottom
    if (!inView && star.key !== keep) continue
    rects.push(rect)
    placed.set(star.key, { x: left ? star.x - gap : star.x + gap, y: star.y + BASELINE * units, anchor: left ? 'end' : 'start' })
  }
  const kept = keepApart(rects)
  for (const key of placed.keys()) if (!kept.has(key)) placed.delete(key)
  return placed
}
