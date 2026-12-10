/** A preview's zoom limits, as a scale where 1 is the fitted size. */
export interface ZoomRange {
  readonly min: number
  readonly max: number
}

/** The first event of a wheel gesture, reduced to what decides who owns the gesture. */
export interface WheelOwnerInput {
  /** Over the stage and cancelable; anything else started elsewhere. */
  readonly originOverStage: boolean
  readonly altOrMeta: boolean
  readonly ctrl: boolean
  readonly horizontal: boolean
  /** Away from the operator: scrolls up, zooms in. */
  readonly forward: boolean
  readonly atFloor: boolean
  /** The stage can still scroll in the wheel's direction. */
  readonly room: boolean
}

export type WheelOwner = 'preview' | 'native'

/** One axis of keeping an image point under the pointer, in the scroller's scroll coordinates. */
export interface AnchorAxis {
  /** The pointer's fraction of the content, from its start edge. */
  readonly fraction: number
  /** The pointer's offset from the scroller's visible start edge. */
  readonly pointer: number
  /** The content's start edge, in scroll coordinates. */
  readonly contentStart: number
  readonly contentSize: number
  readonly maxScroll: number
}

/** How much one pixel of wheel travel zooms: a 100 px mouse notch is about 1.2×. */
const ZOOM_PER_WHEEL_PIXEL = Math.log(1.2) / 100
/** The pixel height browsers use for one wheel line. */
const WHEEL_LINE_PX = 16
/** Half a percentage point: closer than this to an end is the end. */
const SETTLE_TOLERANCE = 0.005
/** Levels closer than this count as equal, so float noise never skips a step. */
const LEVEL_EPSILON = 1e-6

/** A wheel delta in pixels, whatever unit the browser reported it in. */
export function wheelDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) {
    return delta * WHEEL_LINE_PX
  }
  if (deltaMode === 2) {
    return delta * pageSize
  }
  return delta
}

/** Sideways when that axis dominates; shift-wheel is sideways even where a browser sends it as vertical. */
export function isHorizontal(deltaX: number, deltaY: number, shift: boolean): boolean {
  return shift || Math.abs(deltaX) > Math.abs(deltaY)
}

/** Who owns a wheel gesture, from its first event: the first row of design D2 that matches. */
export function wheelOwner(input: WheelOwnerInput): WheelOwner {
  if (!input.originOverStage || input.altOrMeta) {
    return 'native'
  }
  if (input.ctrl) {
    return 'preview'
  }
  if (input.horizontal) {
    return 'native'
  }
  if (!input.atFloor) {
    return 'preview'
  }
  if (input.room) {
    return 'native'
  }
  return input.forward ? 'preview' : 'native'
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

/** The zoom after a wheel movement of `deltaY` pixels; negative zooms in. */
export function wheelZoom(zoom: number, deltaY: number, range: ZoomRange): number {
  return settle(zoom * Math.exp(-deltaY * ZOOM_PER_WHEEL_PIXEL), range)
}

/** The next fixed level above or below a zoom, which need not be a level itself. */
export function stepZoom(zoom: number, levels: readonly number[], direction: 1 | -1): number {
  if (direction === 1) {
    return levels.find((level) => level > zoom + LEVEL_EPSILON) ?? levels[levels.length - 1]
  }
  return levels.findLast((level) => level < zoom - LEVEL_EPSILON) ?? levels[0]
}

/** The scroll offset that puts the anchored image point back under the pointer. */
export function anchorScroll(axis: AnchorAxis): number {
  const wanted = axis.contentStart + axis.fraction * axis.contentSize - axis.pointer
  return Math.min(axis.maxScroll, Math.max(0, wanted))
}

/** The zoom an image is requested at: rounded up to a step, so a smooth zoom refetches rarely. */
export function requestZoom(zoom: number, step = 0.5): number {
  return Math.ceil(zoom / step - LEVEL_EPSILON) * step
}
