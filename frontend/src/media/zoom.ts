import type { Size } from './photo-frame'

/** A preview's zoom limits, as a scale where 1 is the fitted size. */
export interface ZoomRange {
  readonly min: number
  readonly max: number
}

/** Where the zoomed content sits: its scale and its top-left corner's offset in the stage, in px. */
export interface Transform {
  readonly scale: number
  readonly x: number
  readonly y: number
}

/** A point or a direction in the stage, in px. */
export interface Point {
  readonly x: number
  readonly y: number
}

/** The first event of a wheel gesture over a stage, reduced to what decides its owner. */
export interface WheelOwnerInput {
  /** Whether the browser lets the event be prevented; one it won't can only be its own. */
  readonly cancelable: boolean
  readonly altOrMeta: boolean
  readonly ctrl: boolean
  /** The picture can move in the gesture's direction. */
  readonly canMove: boolean
}

/** `zoom`: ours. `pan`: the library's. `native`: the page's. */
export type WheelOwner = 'zoom' | 'pan' | 'native'

/** How much one pixel of wheel travel zooms: a 100 px mouse notch is about 1.2×. */
const ZOOM_PER_WHEEL_PIXEL = Math.log(1.2) / 100
/** The pixel height browsers use for one wheel line. */
const WHEEL_LINE_PX = 16
/** Half a percentage point: closer than this to an end is the end. */
const SETTLE_TOLERANCE = 0.005
/** Levels closer than this count as equal, so float noise never skips a step. */
const LEVEL_EPSILON = 1e-6
/** Closer than this, in px, a picture's edge counts as resting on the stage's edge. */
const EDGE_TOLERANCE_PX = 0.5
/** An arrow key moves the picture by this share of the stage. */
const ARROW_STEP = 0.1

/** A wheel delta in pixels, whatever unit the browser reported it in. */
/**
 * The content's box in whole pixels, as the library measures it (`offsetWidth`), or null when it
 * has no area. The controller and the rendered content both use it, so they agree on the bounds.
 */
export function pixelBox(size: Size | null): Size | null {
  if (!size) {
    return null
  }
  const width = Math.round(size.width)
  const height = Math.round(size.height)
  return width > 0 && height > 0 ? { width, height } : null
}

export function wheelDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) {
    return delta * WHEEL_LINE_PX
  }
  if (deltaMode === 2) {
    return delta * pageSize
  }
  return delta
}

/** Who owns a wheel gesture, from its first event: the first row of design D2 that matches. */
export function wheelOwner(input: WheelOwnerInput): WheelOwner {
  if (!input.cancelable || input.altOrMeta) {
    return 'native'
  }
  if (input.ctrl) {
    return 'zoom'
  }
  return input.canMove ? 'pan' : 'native'
}

/** The way a plain wheel moves the view; shift turns vertical travel sideways, as the library does. */
export function panDirection(deltaX: number, deltaY: number, shift: boolean): Point {
  if (shift && deltaX === 0) {
    return { x: deltaY, y: 0 }
  }
  return { x: deltaX, y: deltaY }
}

/**
 * Whether the view can move that way: a positive direction reveals more of the picture's right or
 * lower part. A diagonal can move if either part can.
 */
export function canMove(transform: Transform, stage: Size, content: Size, direction: Point) {
  const right = transform.x + content.width * transform.scale
  const bottom = transform.y + content.height * transform.scale
  const towardRight = direction.x > 0 && right > stage.width + EDGE_TOLERANCE_PX
  const towardLeft = direction.x < 0 && transform.x < -EDGE_TOLERANCE_PX
  const towardBottom = direction.y > 0 && bottom > stage.height + EDGE_TOLERANCE_PX
  const towardTop = direction.y < 0 && transform.y < -EDGE_TOLERANCE_PX
  return towardRight || towardLeft || towardBottom || towardTop
}

/** One axis of a position: centred where the picture is smaller, otherwise within its edges. */
function clampAxis(offset: number, contentSize: number, stageSize: number) {
  if (contentSize <= stageSize) {
    return (stageSize - contentSize) / 2
  }
  return Math.min(0, Math.max(stageSize - contentSize, offset))
}

/** A position at a scale, as the library bounds it (`limitToBounds`, `centerZoomedOut`). */
export function clampPosition(scale: number, x: number, y: number, stage: Size, content: Size) {
  return {
    x: clampAxis(x, content.width * scale, stage.width),
    y: clampAxis(y, content.height * scale, stage.height),
  }
}

/**
 * Where a picture starts and where Fit returns it: centred, or at the top of a document taller
 * than the stage. The library re-centres a shorter one on its first alignment (1286–1292).
 */
export function startPlacement(stage: Size, content: Size, alignTop: boolean): Transform {
  const centred = clampPosition(1, 0, 0, stage, content)
  return { scale: 1, x: centred.x, y: alignTop && content.height > stage.height ? 0 : centred.y }
}

export function isStartPlacement(transform: Transform, start: Transform): boolean {
  return (
    Math.abs(transform.scale - start.scale) < LEVEL_EPSILON &&
    Math.abs(transform.x - start.x) < EDGE_TOLERANCE_PX &&
    Math.abs(transform.y - start.y) < EDGE_TOLERANCE_PX
  )
}

/**
 * The transform for a new scale that keeps the picture point under `point` in place, clamped to
 * the range and to the picture's edges, since the library's `setTransform` clamps neither.
 */
export function boundedTransform(
  from: Transform,
  nextScale: number,
  point: Point,
  stage: Size,
  content: Size,
  range: ZoomRange,
): Transform {
  const scale = Math.min(range.max, Math.max(range.min, nextScale))
  const pictureX = (point.x - from.x) / from.scale
  const pictureY = (point.y - from.y) / from.scale
  const position = clampPosition(
    scale,
    point.x - pictureX * scale,
    point.y - pictureY * scale,
    stage,
    content,
  )
  return { scale, ...position }
}

/** One arrow key's move: a tenth of the stage in that direction, within the picture's edges. */
export function panStep(from: Transform, direction: Point, stage: Size, content: Size): Transform {
  const x = from.x - Math.sign(direction.x) * stage.width * ARROW_STEP
  const y = from.y - Math.sign(direction.y) * stage.height * ARROW_STEP
  return { scale: from.scale, ...clampPosition(from.scale, x, y, stage, content) }
}

/** Clamps a zoom to its range, snapping to an end within half a percentage point of it. */
export function settle(zoom: number, range: ZoomRange): number {
  if (zoom - range.min < SETTLE_TOLERANCE) {
    return range.min
  }
  if (range.max - zoom < SETTLE_TOLERANCE) {
    return range.max
  }
  return zoom
}

/**
 * The zoom after a wheel movement of `deltaY` pixels; negative zooms in. Only clamped: snapping
 * each event would swallow a trackpad's one-pixel movements near an end, so the settle snaps.
 */
export function wheelZoom(zoom: number, deltaY: number, range: ZoomRange): number {
  return Math.min(range.max, Math.max(range.min, zoom * Math.exp(-deltaY * ZOOM_PER_WHEEL_PIXEL)))
}

/** The next fixed level above or below a zoom, which need not be a level itself. */
export function stepZoom(zoom: number, levels: readonly number[], direction: 1 | -1): number {
  if (direction === 1) {
    return levels.find((level) => level > zoom + LEVEL_EPSILON) ?? levels[levels.length - 1]
  }
  return levels.findLast((level) => level < zoom - LEVEL_EPSILON) ?? levels[0]
}

/** The zoom an image is requested at: rounded up to a step, so a smooth zoom refetches rarely. */
export function requestZoom(zoom: number, step = 0.5): number {
  return Math.ceil(zoom / step - LEVEL_EPSILON) * step
}
