import type { ReactZoomPanPinchRef } from 'react-zoom-pan-pinch'
import type { Size } from './photo-frame'
import {
  claimGesture,
  GESTURE_GAP_MS,
  ownsGesture,
  startsGesture,
  watchWheelGestures,
} from './wheel-gesture'
import {
  boundedTransform,
  canMove,
  isStartPlacement,
  panDirection,
  panStep,
  settle,
  startPlacement,
  stepZoom,
  wheelDelta,
  wheelOwner,
  wheelZoom,
  type Point,
  type Transform,
  type ZoomRange,
} from './zoom'

/** What the controller reads from its component on every event, so it never holds stale props. */
export interface PanZoomOptions {
  readonly range: ZoomRange
  readonly levels: readonly number[]
  /** The fitted picture box at zoom 1, or null before it is known. */
  readonly content: Size | null
  readonly alignTop: boolean
  readonly disabled: boolean
  readonly onZoom: (shown: number, atStart: boolean) => void
  readonly onSettle: (settled: number) => void
}

export interface PanZoomController {
  /** Binds the stage's listeners; returns the unbinding. */
  bind: (stage: HTMLElement) => () => void
  /** Forgets every zoom in progress, for new content in a remounted library. */
  reset: () => void
  step: (direction: 1 | -1) => void
  fit: () => void
  /** Handles a key aimed at the stage itself; returns whether it did. */
  key: (event: KeyboardEvent) => boolean
  /** The library's callbacks, passed straight to `TransformWrapper`. */
  library: {
    onTransform: (state: { scale: number; positionX: number; positionY: number }) => void
    onZoomStart: () => void
    onZoomStop: () => void
    onPinchStart: () => void
    onPinchStop: () => void
    onPanningStart: (ref: ReactZoomPanPinchRef, event: Event) => void
    onPanningStop: () => void
  }
  /** Refreshes the cursor when something other than a transform changes it. */
  refresh: () => void
}

/** Button and key zooms ease over this long. */
const STEP_MS = 200
/** Arrow-key pans ease over this long. */
const PAN_MS = 150
/**
 * Our wheel zoom's duration. A zero-length `setTransform` loses to a running animation's next
 * frame; a nonzero one cancels it (design O9, O10).
 */
const INSTANT_MS = 1
/** The most frames to wait for the library's animation to end before settling anyway. */
const MAX_IDLE_FRAMES = 60

/** Safari's pinch events, which carry a scale instead of a wheel delta. */
interface GestureEvent extends UIEvent {
  readonly scale: number
  readonly clientX: number
  readonly clientY: number
}

/**
 * Owns the input the library doesn't handle to the app's contract (design D2–D5): who owns each
 * wheel gesture, ctrl-wheel and Safari pinch zoom, when a zoom has settled, the buttons, the keys
 * and the grab cursor. The library renders, pans, flings, handles touch and double-clicks.
 */
export function createPanZoomController(
  options: () => PanZoomOptions,
  library: () => ReactZoomPanPinchRef | null,
): PanZoomController {
  let stage: HTMLElement | null = null
  // Identifies this stage as a gesture's owner in the window's shared gesture tracker.
  const token = {}
  let wheelKind: 'zoom' | 'pan' | null = null

  // Zoom inputs and settling (design D3): only the latest input settles, once.
  let sequence = 0
  // Our own setTransform and resetTransform animations still running.
  let ownAnimations = 0
  let libraryZoom: number | null = null
  // The library's zoom start/stop pairs still open: every start gets exactly one stop (1107–1124,
  // 2458–2467), and overlapping pairs (Fit's, a double-click's) are one input.
  let libraryPairs = 0
  let pinchZoom: number | null = null
  let wheelZoomInput: number | null = null
  let wheelEndTimer: ReturnType<typeof setTimeout> | undefined
  let safari: { scale: number; input: number } | null = null
  let safariTwinsUntil = Number.NEGATIVE_INFINITY

  // The pending wheel or Safari zoom, applied once per frame (design D2).
  let pending: Transform | null = null
  // The last frame's zoom, which the library applies on a later frame: the next one builds on it.
  let submitted: Transform | null = null
  let frame: number | null = null

  // The zoom holder: prevents ctrl-wheel outside the stage while a zoom gesture is the stage's.
  let holding = false
  let holderTimer: ReturnType<typeof setTimeout> | undefined

  // The target of the eased step running now, so a press made during it steps on from there.
  let stepTarget: { input: number; scale: number } | null = null

  let dragging = false
  let shown = { zoom: 1, atStart: true }

  function stageSize(): Size {
    return { width: stage?.clientWidth ?? 0, height: stage?.clientHeight ?? 0 }
  }

  function current(): Transform | null {
    const instance = library()?.instance
    if (!instance) {
      return null
    }
    const { scale, positionX, positionY } = instance.state
    return { scale, x: positionX, y: positionY }
  }

  function stagePoint(clientX: number, clientY: number): Point {
    const box = stage?.getBoundingClientRect()
    return { x: clientX - (box?.left ?? 0), y: clientY - (box?.top ?? 0) }
  }

  function stageCentre(): Point {
    const size = stageSize()
    return { x: size.width / 2, y: size.height / 2 }
  }

  function startZoom(): number {
    sequence += 1
    return sequence
  }

  /** An input that moves the picture after a newer one started becomes the latest again. */
  function latest(input: number | null): number {
    return input === sequence ? input : startZoom()
  }

  /** Settles an input once its transform has stopped moving, if it is still the latest. */
  function endZoom(input: number) {
    if (input !== sequence) {
      return
    }
    let frames = 0

    function settleWhenIdle() {
      if (!stage || input !== sequence) {
        return
      }
      const running = library()?.instance.animation != null
      if (running && frames < MAX_IDLE_FRAMES) {
        frames += 1
        requestAnimationFrame(settleWhenIdle)
        return
      }
      // Retired, so a later end of the same input can't settle it again.
      sequence += 1
      settleAt(current())
    }

    requestAnimationFrame(settleWhenIdle)
  }

  function settleAt(transform: Transform | null) {
    const { range, onSettle } = options()
    if (!transform) {
      return
    }
    const snapped = settle(transform.scale, range)
    if (snapped !== transform.scale) {
      void apply(snapTransform(transform, snapped), INSTANT_MS)
    }
    onSettle(snapped)
  }

  function snapTransform(transform: Transform, scale: number): Transform {
    const { content, range } = options()
    if (!content) {
      return transform
    }
    return boundedTransform(transform, scale, stageCentre(), stageSize(), content, range)
  }

  function apply(transform: Transform, duration: number): Promise<void> {
    const ref = library()
    if (!ref) {
      return Promise.resolve()
    }
    return own(ref.setTransform(transform.x, transform.y, transform.scale, duration))
  }

  function own(animation: Promise<void>): Promise<void> {
    ownAnimations += 1
    return animation.finally(() => {
      ownAnimations -= 1
    })
  }

  function discardPending() {
    pending = null
    submitted = null
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }

  function flushPending() {
    const next = pending
    discardPending()
    if (next) {
      submitted = next
      void apply(next, INSTANT_MS).finally(() => {
        // Applied, or cancelled by a newer animation or the library's own gesture.
        if (submitted === next) {
          submitted = null
        }
      })
    }
  }

  /** Composes a zoom by `factor` around a point onto the pending target. */
  function composeZoom(scaleOf: (scale: number) => number, point: Point) {
    const { content, range } = options()
    const base = pending ?? submitted ?? current()
    if (!content || !base) {
      return
    }
    pending = boundedTransform(base, scaleOf(base.scale), point, stageSize(), content, range)
    if (frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null
        flushPending()
      })
    }
  }

  function hold() {
    if (!holding) {
      addEventListener('wheel', handleOutsideWheel, { capture: true, passive: false })
      holding = true
    }
    clearTimeout(holderTimer)
    holderTimer = setTimeout(release, GESTURE_GAP_MS)
  }

  function release() {
    clearTimeout(holderTimer)
    if (holding) {
      removeEventListener('wheel', handleOutsideWheel, { capture: true })
      holding = false
    }
  }

  function handleOutsideWheel(event: WheelEvent) {
    if (stage?.contains(event.target as Node)) {
      return
    }
    const zoomGesture = ownsGesture(token) && wheelKind === 'zoom'
    if (!event.ctrlKey || !(zoomGesture || safari)) {
      return
    }
    if (event.cancelable) {
      event.preventDefault()
    }
    hold()
    if (zoomGesture) {
      // Still our gesture, so it settles once, when the gesture ends wherever the pointer is.
      endWheelZoomLater()
    }
  }

  function chooseOwner(event: WheelEvent): 'zoom' | 'pan' | 'native' {
    const { content } = options()
    const transform = current()
    const pageSize = stageSize().height
    const deltaX = wheelDelta(event.deltaX, event.deltaMode, pageSize)
    const deltaY = wheelDelta(event.deltaY, event.deltaMode, pageSize)
    const movable =
      content !== null &&
      transform !== null &&
      canMove(transform, stageSize(), content, panDirection(deltaX, deltaY, event.shiftKey))
    return wheelOwner({
      cancelable: event.cancelable,
      altOrMeta: event.altKey || event.metaKey,
      ctrl: event.ctrlKey,
      canMove: movable,
    })
  }

  function endWheelZoomLater() {
    clearTimeout(wheelEndTimer)
    wheelEndTimer = setTimeout(() => {
      flushPending()
      if (wheelZoomInput !== null) {
        endZoom(wheelZoomInput)
        wheelZoomInput = null
      }
    }, GESTURE_GAP_MS)
  }

  function handleWheel(event: WheelEvent) {
    const isNew = startsGesture(event)
    const { disabled, content } = options()
    if (disabled || !content || !library()) {
      // The page's: the library never sees it.
      event.stopPropagation()
      return
    }
    const safariTwin = safari !== null || event.timeStamp < safariTwinsUntil
    if (event.ctrlKey && safariTwin) {
      // Safari's own pinch events zoom; this twin must neither zoom again nor zoom the page.
      if (event.cancelable) {
        event.preventDefault()
      }
      event.stopPropagation()
      return
    }
    if (isNew) {
      const owner = chooseOwner(event)
      wheelKind = owner === 'native' ? null : owner
      if (owner !== 'native') {
        claimGesture(token)
      }
    }
    if (!ownsGesture(token) || wheelKind === null) {
      event.stopPropagation()
      return
    }
    if (event.cancelable) {
      event.preventDefault()
    }
    if (wheelKind === 'pan') {
      // The library pans it; preventing here also keeps the page still during a library drag.
      return
    }
    event.stopPropagation()
    hold()
    if (event.deltaY === 0) {
      return
    }
    wheelZoomInput = latest(wheelZoomInput)
    const deltaY = wheelDelta(event.deltaY, event.deltaMode, stageSize().height)
    const { range } = options()
    composeZoom(
      (scale) => wheelZoom(scale, deltaY, range),
      stagePoint(event.clientX, event.clientY),
    )
    endWheelZoomLater()
  }

  function handleGestureStart(event: Event) {
    if (options().disabled) {
      return
    }
    event.preventDefault()
    safari = { scale: 1, input: startZoom() }
    hold()
  }

  function handleGestureChange(event: Event) {
    if (!safari) {
      return
    }
    if (options().disabled) {
      safari = null
      return
    }
    event.preventDefault()
    const gesture = event as GestureEvent
    const factor = gesture.scale / safari.scale
    safari.scale = gesture.scale
    safari.input = latest(safari.input)
    const { range } = options()
    composeZoom(
      (scale) => Math.min(range.max, Math.max(range.min, scale * factor)),
      stagePoint(gesture.clientX, gesture.clientY),
    )
    hold()
  }

  function handleGestureEnd(event: Event) {
    if (!safari) {
      return
    }
    event.preventDefault()
    const input = safari.input
    safari = null
    safariTwinsUntil = event.timeStamp + GESTURE_GAP_MS
    flushPending()
    endZoom(input)
    hold()
  }

  function handleTouchEnd(event: TouchEvent) {
    // A tap's emulated mouse events would reach the library's mouse handlers, whose press
    // cancels the double-tap zoom it has just started.
    if (event.cancelable) {
      event.preventDefault()
    }
  }

  function handleTouchCancel() {
    // The library listens for touchend but not touchcancel; a touchend ends its pan and pinch.
    const wrapper = library()?.instance.wrapperComponent
    wrapper?.dispatchEvent(new Event('touchend'))
    endPinch()
  }

  function endPinch() {
    if (pinchZoom !== null) {
      const input = pinchZoom
      pinchZoom = null
      endZoom(input)
    }
  }

  function refresh() {
    if (!stage) {
      return
    }
    const { content, disabled } = options()
    const transform = current()
    let pan: string | undefined
    if (dragging) {
      pan = 'dragging'
    } else if (!disabled && content && transform) {
      const size = stageSize()
      const larger =
        content.width * transform.scale > size.width + 0.5 ||
        content.height * transform.scale > size.height + 0.5
      pan = larger ? 'ready' : undefined
    }
    if (stage.dataset.pan === pan) {
      return
    }
    if (pan) {
      stage.dataset.pan = pan
    } else {
      delete stage.dataset.pan
    }
  }

  function reportTransform(transform: Transform) {
    const { content, alignTop, onZoom } = options()
    const start = content ? startPlacement(stageSize(), content, alignTop) : null
    const atStart = start ? isStartPlacement(transform, start) : true
    if (shown.zoom !== transform.scale || shown.atStart !== atStart) {
      shown = { zoom: transform.scale, atStart }
      onZoom(transform.scale, atStart)
    }
    refresh()
  }

  function step(direction: 1 | -1) {
    const { content, levels, range } = options()
    const from = current()
    if (!content || !from || options().disabled) {
      return
    }
    discardPending()
    const base = stepTarget?.input === sequence ? stepTarget.scale : from.scale
    const input = startZoom()
    const target = stepZoom(base, levels, direction)
    stepTarget = { input, scale: target }
    const next = boundedTransform(from, target, stageCentre(), stageSize(), content, range)
    void apply(next, STEP_MS).then(() => {
      if (stepTarget?.input === input) {
        stepTarget = null
      }
      endZoom(input)
    })
  }

  function fit() {
    const ref = library()
    if (!ref || options().disabled) {
      return
    }
    discardPending()
    const input = startZoom()
    // A reset fires the library's own zoom pair, whose input then settles in this one's place.
    void own(ref.resetTransform(STEP_MS)).then(() => endZoom(input))
  }

  function key(event: KeyboardEvent): boolean {
    if (event.target !== stage || event.ctrlKey || event.metaKey || event.altKey) {
      return false
    }
    const arrows: Record<string, Point> = {
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
    }
    const direction = arrows[event.key]
    if (direction) {
      return panByKey(direction)
    }
    if (event.key === '+' || event.key === '=') {
      step(1)
      return true
    }
    if (event.key === '-' || event.key === '−') {
      step(-1)
      return true
    }
    if (event.key === '0') {
      fit()
      return true
    }
    return false
  }

  function panByKey(direction: Point): boolean {
    const { content, disabled } = options()
    const from = current()
    if (disabled || !content || !from || !canMove(from, stageSize(), content, direction)) {
      return false
    }
    discardPending()
    void apply(panStep(from, direction, stageSize(), content), PAN_MS)
    return true
  }

  function reset() {
    discardPending()
    clearTimeout(wheelEndTimer)
    sequence += 1
    libraryZoom = null
    libraryPairs = 0
    pinchZoom = null
    wheelZoomInput = null
    safari = null
    dragging = false
    shown = { zoom: 1, atStart: true }
    refresh()
  }

  function bind(element: HTMLElement) {
    stage = element
    const unwatch = watchWheelGestures()
    element.addEventListener('wheel', handleWheel, { capture: true, passive: false })
    element.addEventListener('gesturestart', handleGestureStart)
    element.addEventListener('gesturechange', handleGestureChange)
    element.addEventListener('gestureend', handleGestureEnd)
    element.addEventListener('touchend', handleTouchEnd, { passive: false })
    element.addEventListener('touchcancel', handleTouchCancel)
    refresh()
    return () => {
      element.removeEventListener('wheel', handleWheel, { capture: true })
      element.removeEventListener('gesturestart', handleGestureStart)
      element.removeEventListener('gesturechange', handleGestureChange)
      element.removeEventListener('gestureend', handleGestureEnd)
      element.removeEventListener('touchend', handleTouchEnd)
      element.removeEventListener('touchcancel', handleTouchCancel)
      unwatch()
      release()
      discardPending()
      clearTimeout(wheelEndTimer)
      delete element.dataset.pan
      if (stage === element) {
        stage = null
      }
    }
  }

  return {
    bind,
    reset,
    step,
    fit,
    key,
    refresh,
    library: {
      onTransform: (state) => {
        if (state.scale !== shown.zoom && ownAnimations === 0) {
          // A frame of the library's own pinch or double-click, which may outlast a newer input.
          pinchZoom = pinchZoom === null ? null : latest(pinchZoom)
          libraryZoom = libraryZoom === null ? null : latest(libraryZoom)
        }
        reportTransform({ scale: state.scale, x: state.positionX, y: state.positionY })
      },
      onZoomStart: () => {
        libraryPairs += 1
        libraryZoom = libraryZoom === null ? startZoom() : latest(libraryZoom)
      },
      onZoomStop: () => {
        libraryPairs = Math.max(0, libraryPairs - 1)
        if (libraryPairs > 0 || libraryZoom === null) {
          return
        }
        const input = libraryZoom
        libraryZoom = null
        endZoom(input)
      },
      onPinchStart: () => {
        pinchZoom ??= startZoom()
        // A second finger turns a pan into a pinch without the library's pan stop.
        dragging = false
        refresh()
      },
      onPinchStop: endPinch,
      onPanningStart: (_ref, event) => {
        // A wheel pan starts here too, but never stops: only a drag closes the hand.
        if (event instanceof WheelEvent) {
          return
        }
        dragging = true
        refresh()
      },
      onPanningStop: () => {
        dragging = false
        refresh()
      },
    },
  }
}
