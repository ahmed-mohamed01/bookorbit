import { computed, onBeforeUnmount, shallowRef, type Ref } from 'vue'
import { useElementSize, usePreferredReducedMotion } from '@vueuse/core'
import { CONSTELLATION_WIDTH, type Constellation, type ConstellationStar } from '../lib/constellation'
import {
  clampCamera,
  easeOutCubic,
  lerpCamera,
  MAX_SCALE,
  viewCentre,
  WHOLE_MAP,
  zoomAbout,
  type Camera,
  type MapPoint,
} from '../lib/constellation-focus'

const MOVE_MS = 380
const ZOOM_STEP = 1.25
/** A pointer that travels less than this, in screen pixels, clicked instead of dragged. */
const DRAG_SLOP = 4

/**
 * The constellation's view: where each star is drawn, the camera over the map, the animated move between the two,
 * and the drag, pinch, wheel and button zooms that change it.
 */
export function useConstellationView(map: Ref<SVGSVGElement | null>, graph: Ref<Constellation>) {
  const { width: pixels } = useElementSize(map)
  const reducedMotion = usePreferredReducedMotion()
  const camera = shallowRef<Camera>(WHOLE_MAP)
  const placed = shallowRef(new Map<string, MapPoint>())

  /** Map units per screen pixel at 1x: the map's drawing space is scaled to the element's width. */
  const unitsPerPixel = computed(() => (pixels.value > 0 ? CONSTELLATION_WIDTH / pixels.value : 1))
  /** Map units per screen pixel at the current zoom; a size times this stays that many pixels on screen. */
  const unitsPerScreenPixel = computed(() => unitsPerPixel.value / camera.value.scale)
  const transform = computed(() => `scale(${camera.value.scale}) translate(${-camera.value.x} ${-camera.value.y})`)
  const canZoomIn = computed(() => camera.value.scale < MAX_SCALE - 0.01)
  const canZoomOut = computed(() => camera.value.scale > 1.01)

  function positionOf(star: ConstellationStar): MapPoint {
    return placed.value.get(star.entity.key) ?? star
  }

  let frame = 0
  /** Where the stars are headed, so a zoom during a move does not stop them part way. */
  let goal = new Map<string, MapPoint>()
  let cameraMoves = true

  function cancelMove() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
  }

  /** Moves the stars and the view to their targets over MOVE_MS; a pan or pinch while it runs keeps the view the user set. */
  function moveTo(targets: Map<string, MapPoint>, view: Camera, instant = false) {
    cancelMove()
    goal = targets
    const stars = graph.value.stars
    const from = new Map(stars.map((star) => [star.entity.key, positionOf(star)]))
    const to = new Map(stars.map((star) => [star.entity.key, targets.get(star.entity.key) ?? { x: star.x, y: star.y }]))
    const fromCamera = camera.value
    cameraMoves = true
    if (instant || reducedMotion.value === 'reduce') {
      placed.value = targets
      camera.value = view
      return
    }
    const start = performance.now()
    const step = (now: number) => {
      const t = easeOutCubic(Math.min(1, (now - start) / MOVE_MS))
      const next = new Map<string, MapPoint>()
      for (const [key, a] of from) {
        const b = to.get(key)!
        next.set(key, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
      }
      placed.value = next
      if (cameraMoves) camera.value = lerpCamera(fromCamera, view, t)
      frame = t < 1 ? requestAnimationFrame(step) : 0
      if (!frame) placed.value = targets
    }
    frame = requestAnimationFrame(step)
  }

  /** Puts every star back on its own spot at once and leaves the view where it is. */
  function sendStarsHome() {
    cancelMove()
    goal = new Map()
    placed.value = goal
  }

  function zoomBy(factor: number) {
    moveTo(goal, zoomAbout(camera.value, factor, viewCentre(camera.value)))
  }

  function zoomIn() {
    zoomBy(ZOOM_STEP)
  }

  function zoomOut() {
    zoomBy(1 / ZOOM_STEP)
  }

  function showWholeMap() {
    moveTo(goal, WHOLE_MAP)
  }

  function mapPoint(clientX: number, clientY: number): MapPoint {
    const rect = map.value!.getBoundingClientRect()
    const view = camera.value
    return {
      x: view.x + ((clientX - rect.left) * unitsPerPixel.value) / view.scale,
      y: view.y + ((clientY - rect.top) * unitsPerPixel.value) / view.scale,
    }
  }

  const pointers = new Map<number, MapPoint>()
  let dragged = false
  let travelled = 0

  function userTakesView() {
    cameraMoves = false
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.size === 1) {
      dragged = false
      travelled = 0
    }
  }

  function handlePointerMove(event: PointerEvent) {
    const last = pointers.get(event.pointerId)
    if (!last) return
    const view = camera.value
    if (pointers.size === 1) {
      const dx = event.clientX - last.x
      const dy = event.clientY - last.y
      travelled += Math.hypot(dx, dy)
      if (travelled > DRAG_SLOP) {
        // Captured only once it is a drag, so a plain click still reaches the star under it.
        if (!dragged) map.value?.setPointerCapture(event.pointerId)
        dragged = true
        userTakesView()
        camera.value = clampCamera({
          ...view,
          x: view.x - (dx * unitsPerPixel.value) / view.scale,
          y: view.y - (dy * unitsPerPixel.value) / view.scale,
        })
      }
    } else if (pointers.size === 2) {
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1]
      const before = Math.hypot(last.x - other.x, last.y - other.y)
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (before > 0) {
        dragged = true
        userTakesView()
        camera.value = zoomAbout(view, after / before, mapPoint((event.clientX + other.x) / 2, (event.clientY + other.y) / 2))
      }
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }

  function handlePointerUp(event: PointerEvent) {
    pointers.delete(event.pointerId)
  }

  /** A pointer that leaves before it became a drag is not captured, so its release would never arrive here. */
  function handlePointerLeave(event: PointerEvent) {
    if (!map.value?.hasPointerCapture(event.pointerId)) pointers.delete(event.pointerId)
  }

  /** Trackpad pinches and Ctrl or Cmd with the wheel zoom; a plain wheel scrolls the page. */
  function handleWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    userTakesView()
    camera.value = zoomAbout(camera.value, Math.exp(-event.deltaY * 0.01), mapPoint(event.clientX, event.clientY))
  }

  /** Whether the pointer press that ends in a click moved the map instead. */
  function wasDragged() {
    return dragged
  }

  onBeforeUnmount(cancelMove)

  return {
    pixels,
    camera,
    unitsPerScreenPixel,
    transform,
    canZoomIn,
    canZoomOut,
    positionOf,
    moveTo,
    sendStarsHome,
    zoomIn,
    zoomOut,
    showWholeMap,
    wasDragged,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerLeave,
    handleWheel,
  }
}
