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
  /** Puts back the last press's input mode, after the library has taken new props. */
  applyInputMode: () => void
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
/** Scales closer than this are the same: an animation's last step can land a float's width off. */
const SAME_SCALE = 1e-6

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
  // A gesture begun on content that has since changed is `spent`: still swallowed, never applied.
  let wheelKind: 'zoom' | 'pan' | 'spent' | null = null

  // Settling (design D3): the zoom settles once, after every zoom activity has ended. Each opener
  // below gets one end, which is safe to call twice.
  const activities = new Set<object>()
  // Bumped when the content changes or the stage unbinds: older activities end into nothing.
  let generation = 0
  // Counts activities begun, so a step can tell whether another zoom came after it.
  let begun = 0
  let settleFrame: number | null = null
  // Set while the snap a settle asked for runs, so its end publishes rather than snapping again.
  let snapping = false
  // Set when a snap was due during a drag; the drag's end settles again.
  let settleAfterDrag = false
  // Whether the last press was a touch, which alone hands a pan at a bound to the page.
  let releasesAtBounds = true
  // Our own setTransform and resetTransform animations still running.
  let ownAnimations = 0
  // The library's zoom start/stop pairs still open, oldest first: every start gets exactly one
  // stop (1107–1124, 2458–2467).
  const libraryPairs: (() => void)[] = []
  let pinch: (() => void) | null = null
  let wheelGesture: (() => void) | null = null
  let wheelEndTimer: ReturnType<typeof setTimeout> | undefined
  let safari: { scale: number; end: () => void } | null = null
  let safariTwinsUntil = Number.NEGATIVE_INFINITY

  // The pending wheel or Safari zoom, applied once per frame (design D2).
  let pending: Transform | null = null
  // The last frame's zoom, which the library applies on a later frame: the next one builds on it.
  let submitted: Transform | null = null
  // The pending zoom's activity, which ends when the library applies or drops it.
  let pendingActivity: (() => void) | null = null
  let frame: number | null = null

  // The zoom holder: prevents ctrl-wheel outside the stage while a zoom gesture is the stage's.
  let holding = false
  let holderTimer: ReturnType<typeof setTimeout> | undefined

  // The target of the eased step running now, so a press made during it steps on from there.
  let stepTarget: { begun: number; scale: number } | null = null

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

  /** Begins a zoom activity; the returned function ends it, once. */
  function begin(): () => void {
    const activity = {}
    const opened = generation
    activities.add(activity)
    begun += 1
    snapping = false
    settleAfterDrag = false
    cancelSettle()
    return () => {
      if (opened !== generation || !activities.delete(activity)) {
        return
      }
      if (activities.size === 0) {
        settleWhenIdle()
      }
    }
  }

  function cancelSettle() {
    if (settleFrame !== null) {
      cancelAnimationFrame(settleFrame)
      settleFrame = null
    }
  }

  /** Settles after the library's last frame, unless another activity begins first. */
  function settleWhenIdle() {
    cancelSettle()

    function settleIfIdle() {
      settleFrame = null
      if (!stage || activities.size > 0) {
        return
      }
      // Every library animation ends and clears itself; a fling can run 800 ms (623–626).
      if (library()?.instance.animation != null) {
        settleFrame = requestAnimationFrame(settleIfIdle)
        return
      }
      settleNow()
    }

    settleFrame = requestAnimationFrame(settleIfIdle)
  }

  /**
   * Publishes the applied zoom. Near an end, it first snaps there as an activity of its own, and
   * publishes once that has run: the snapped end, or wherever an interruption left the picture.
   */
  function settleNow() {
    const transform = current()
    if (!transform) {
      return
    }
    const { range, onSettle } = options()
    const snapped = settle(transform.scale, range)
    const atEnd = Math.abs(snapped - transform.scale) < SAME_SCALE
    if (!atEnd && !snapping && dragging()) {
      // A snap would move the picture under the drag's anchor.
      settleAfterDrag = true
      return
    }
    if (!atEnd && !snapping) {
      const end = begin()
      snapping = true
      void apply(snapTransform(transform, snapped), INSTANT_MS).then(end)
      return
    }
    snapping = false
    onSettle(atEnd ? snapped : transform.scale)
  }

  /** Ends every activity without settling, for new content or an unbound stage. */
  function forgetActivities() {
    generation += 1
    activities.clear()
    libraryPairs.length = 0
    pinch = null
    wheelGesture = null
    safari = null
    pendingActivity = null
    stepTarget = null
    snapping = false
    settleAfterDrag = false
    if (wheelKind !== null) {
      wheelKind = 'spent'
    }
    clearTimeout(wheelEndTimer)
    cancelSettle()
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
    retireWheelAlignment()
    ownAnimations += 1
    return untilIdle(animation).finally(() => {
      ownAnimations -= 1
    })
  }

  /**
   * A wheel pan leaves the library a timer that aligns to the bounds it cached at the pan's scale
   * (2358–2365); our transforms, and the library's own zooms, are already in their own bounds. Clearing it also makes the next wheel
   * pan start a sequence, which recalculates the bounds (2342–2350).
   */
  function retireWheelAlignment() {
    const instance = library()?.instance
    if (instance?.wheelAnimationTimer != null) {
      clearTimeout(instance.wheelAnimationTimer)
      instance.wheelAnimationTimer = null
    }
  }

  /**
   * Resolves with the animation's promise, or on the first frame the library has no animation: a
   * drag's release drops a running one without settling its promise (`handlePanningEnd`, 807–848).
   */
  function untilIdle(animation: Promise<void>): Promise<void> {
    return new Promise((resolve) => {
      let done = false

      function finish() {
        done = true
        resolve()
      }

      function watch() {
        if (done) {
          return
        }
        if (library()?.instance.animation == null) {
          finish()
          return
        }
        requestAnimationFrame(watch)
      }

      void animation.then(finish)
      requestAnimationFrame(watch)
    })
  }

  function cancelFrame() {
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }

  /** Drops the pending zoom, for an input that replaces it with its own animation. */
  function discardPending() {
    cancelFrame()
    pending = null
    submitted = null
    const end = pendingActivity
    pendingActivity = null
    end?.()
  }

  function flushPending() {
    cancelFrame()
    const next = pending
    const end = pendingActivity
    pending = null
    pendingActivity = null
    if (!next || dragging()) {
      end?.()
      return
    }
    submitted = next
    void apply(next, INSTANT_MS).finally(() => {
      // Applied, or cancelled by a newer animation or the library's own gesture.
      if (submitted === next) {
        submitted = null
      }
      end?.()
    })
  }

  /** Composes a zoom by `factor` around a point onto the pending target. */
  /**
   * A drag maps the pointer to a position from where it started, at that scale; the library can't
   * re-anchor it for a transform of ours, so a zoom or key pan during a drag would snap back on
   * the next move. Ours wait for the drag to end.
   */
  function dragging() {
    return library()?.instance.isPanning === true
  }

  function composeZoom(scaleOf: (scale: number) => number, point: Point) {
    const { content, range } = options()
    const base = pending ?? submitted ?? current()
    if (!content || !base || dragging()) {
      return
    }
    pending = boundedTransform(base, scaleOf(base.scale), point, stageSize(), content, range)
    pendingActivity ??= begin()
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
    holderTimer = setTimeout(expireHolder, GESTURE_GAP_MS)
  }

  /** The holder's gap has passed: kept while a Safari pinch is open, whose end restarts it. */
  function expireHolder() {
    if (safari) {
      holderTimer = setTimeout(expireHolder, GESTURE_GAP_MS)
      return
    }
    release()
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
    const twin = isSafariTwin(event)
    const ours = ownsGesture(token) && (wheelKind === 'zoom' || wheelKind === 'spent')
    if (!event.ctrlKey || !(ours || twin)) {
      return
    }
    if (event.cancelable) {
      event.preventDefault()
    }
    hold()
    if (ours && wheelKind === 'zoom' && !twin) {
      // Still our gesture: it stays open until its last event, wherever the pointer is.
      continueWheelZoom(event)
    }
  }

  /** A ctrl-wheel that Safari sends alongside its own pinch events, which zoom instead. */
  function isSafariTwin(event: WheelEvent): boolean {
    return safari !== null || event.timeStamp < safariTwinsUntil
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

  /** Keeps the wheel zoom open until 200 ms after its last moving event, as the tracker does. */
  function continueWheelZoom(event: WheelEvent) {
    if (event.deltaX === 0 && event.deltaY === 0) {
      return
    }
    wheelGesture ??= begin()
    clearTimeout(wheelEndTimer)
    wheelEndTimer = setTimeout(() => {
      flushPending()
      const end = wheelGesture
      wheelGesture = null
      end?.()
    }, GESTURE_GAP_MS)
  }

  function handleWheel(event: WheelEvent) {
    const isNew = startsGesture(event)
    if (!isNew && wheelKind === 'spent' && ownsGesture(token)) {
      // Begun on content that has gone, even when nothing replaced it: kept from the page, applied
      // to nothing, and off the stage too until the gesture ends.
      if (event.cancelable) {
        event.preventDefault()
      }
      event.stopPropagation()
      if (event.ctrlKey) {
        hold()
      }
      return
    }
    const { disabled, content } = options()
    if (disabled || !content || !library()) {
      // The page's: the library never sees it.
      event.stopPropagation()
      return
    }
    if (event.ctrlKey && isSafariTwin(event)) {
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
    continueWheelZoom(event)
    if (event.deltaY === 0) {
      return
    }
    const deltaY = wheelDelta(event.deltaY, event.deltaMode, stageSize().height)
    const { range } = options()
    composeZoom(
      (scale) => wheelZoom(scale, deltaY, range),
      stagePoint(event.clientX, event.clientY),
    )
  }

  function handleGestureStart(event: Event) {
    if (options().disabled) {
      return
    }
    event.preventDefault()
    safari?.end()
    safari = { scale: 1, end: begin() }
    hold()
  }

  function handleGestureChange(event: Event) {
    if (!safari) {
      return
    }
    if (options().disabled) {
      safari.end()
      safari = null
      return
    }
    event.preventDefault()
    const gesture = event as GestureEvent
    const factor = gesture.scale / safari.scale
    safari.scale = gesture.scale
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
    const { end } = safari
    safari = null
    safariTwinsUntil = event.timeStamp + GESTURE_GAP_MS
    flushPending()
    end()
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
    dragEnded()
  }

  /**
   * The library hands a pan whose first move heads into a resting bound back to the page
   * (`releaseAtBounds`, 2943–2957), for mouse and touch alike. Only a touch should go: a finger at
   * an edge scrolls the page, while a mouse drag along an edge keeps the picture. These run before
   * the library sees the press, which reads its setup on the first move.
   */
  function handleMousePress() {
    releasesAtBounds = false
    applyInputMode()
  }

  function handleTouchPress() {
    releasesAtBounds = true
    applyInputMode()
  }

  /** Sets the library's flag from the last press; the library rebuilds it on each props update. */
  function applyInputMode() {
    const setup = library()?.instance.setup
    if (setup) {
      setup.panning.releaseAtBounds = releasesAtBounds
    }
  }

  function handleBlur() {
    // A Safari pinch may lose its `gestureend` with the focus; it ends here, as that would end it.
    if (safari) {
      const { end } = safari
      safari = null
      flushPending()
      end()
    }
    // The library ends a pan on blur without `onPanningStop` (3110–3118), whichever listener runs
    // first: read it on the next frame.
    requestAnimationFrame(dragEnded)
  }

  /** Reads the hand again, and settles if a snap waited for the drag. */
  function dragEnded() {
    refresh()
    if (settleAfterDrag && activities.size === 0 && !dragging()) {
      settleAfterDrag = false
      settleWhenIdle()
    }
  }

  function endPinch() {
    const end = pinch
    pinch = null
    end?.()
  }

  function refresh() {
    if (!stage) {
      return
    }
    const { content, disabled } = options()
    const transform = current()
    let pan: string | undefined
    if (dragging()) {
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
    if (!content || !from || options().disabled || dragging()) {
      return
    }
    discardPending()
    // A press during a step, with no other zoom since, steps on from that step's target.
    const base = stepTarget?.begun === begun ? stepTarget.scale : from.scale
    const end = begin()
    const target = stepZoom(base, levels, direction)
    const mine = { begun, scale: target }
    stepTarget = mine
    const next = boundedTransform(from, target, stageCentre(), stageSize(), content, range)
    void apply(next, STEP_MS).then(() => {
      if (stepTarget === mine) {
        stepTarget = null
      }
      end()
    })
  }

  function fit() {
    const ref = library()
    if (!ref || options().disabled || dragging()) {
      return
    }
    discardPending()
    // The reset may also fire the library's zoom pair; the zoom settles once both have ended.
    const end = begin()
    const { state, animation } = ref.instance
    const atRawStart = state.scale === 1 && state.positionX === 0 && state.positionY === 0
    // From the library's raw start the reset does nothing (1293–1297), not even stop a step under
    // way; staying put with a transform of our own stops it.
    const reset =
      atRawStart && animation != null
        ? ref.setTransform(0, 0, 1, INSTANT_MS)
        : ref.resetTransform(STEP_MS)
    void own(reset).then(end)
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
    if (dragging()) {
      return true
    }
    discardPending()
    void apply(panStep(from, direction, stageSize(), content), PAN_MS)
    return true
  }

  function reset() {
    forgetActivities()
    discardPending()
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
    element.addEventListener('mousedown', handleMousePress, { capture: true })
    element.addEventListener('touchstart', handleTouchPress, { capture: true })
    addEventListener('blur', handleBlur)
    refresh()
    return () => {
      element.removeEventListener('wheel', handleWheel, { capture: true })
      element.removeEventListener('gesturestart', handleGestureStart)
      element.removeEventListener('gesturechange', handleGestureChange)
      element.removeEventListener('gestureend', handleGestureEnd)
      element.removeEventListener('touchend', handleTouchEnd)
      element.removeEventListener('touchcancel', handleTouchCancel)
      element.removeEventListener('mousedown', handleMousePress, { capture: true })
      element.removeEventListener('touchstart', handleTouchPress, { capture: true })
      removeEventListener('blur', handleBlur)
      unwatch()
      release()
      forgetActivities()
      discardPending()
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
    applyInputMode,
    library: {
      onTransform: (state) => {
        if (state.scale !== shown.zoom && ownAnimations === 0 && activities.size === 0) {
          // A zoom of the library's own that began without a start we heard: it settles once
          // its frames stop.
          const end = begin()
          requestAnimationFrame(end)
        }
        reportTransform({ scale: state.scale, x: state.positionX, y: state.positionY })
      },
      onZoomStart: () => {
        // The library's own zoom leaves the pan's cached bounds behind too (its reset, 1286).
        retireWheelAlignment()
        libraryPairs.push(begin())
      },
      onZoomStop: () => {
        libraryPairs.shift()?.()
      },
      onPinchStart: () => {
        pinch ??= begin()
        // A second finger turns a pan into a pinch without the library's pan stop.
        refresh()
      },
      onPinchStop: endPinch,
      // The hand reads the library's `isPanning`, which a wheel pan never sets.
      onPanningStart: refresh,
      onPanningStop: dragEnded,
    },
  }
}
