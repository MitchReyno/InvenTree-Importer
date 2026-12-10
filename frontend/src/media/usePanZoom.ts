import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  claimGesture,
  GESTURE_GAP_MS,
  markHandled,
  ownsGesture,
  startsGesture,
  wasHandled,
  watchWheelGestures,
} from './wheel-gesture'
import {
  anchorScroll,
  isHorizontal,
  wheelDelta,
  wheelOwner,
  wheelZoom,
  settle,
  type ZoomRange,
} from './zoom'

/** A ref for the same scroller that the caller also needs, such as one that measures it. */
export type ScrollerRef = (element: HTMLElement | null) => void | (() => void)

export interface PanZoomOptions {
  /** The zoom the component owns, as a scale where 1 is the fitted size. */
  zoom: number
  onZoom: (zoom: number) => void
  range: ZoomRange
  /** Set while there is nothing to zoom: no image, a failed one, or no fit yet. */
  disabled?: boolean
  /** Changes when the content is laid out anew at the same zoom, such as another picture. */
  contentKey?: string
  /** Must be stable; the hook's ref runs it and its cleanup with its own. */
  alsoRef?: ScrollerRef
}

/** How far a pressed mouse moves before the press becomes a pan rather than a click. */
const DRAG_THRESHOLD_PX = 4
/** How wide an overlay scrollbar's band is, where a press scrolls rather than pans. */
const OVERLAY_SCROLLBAR_PX = 16
/** How soon after a pan its click must arrive to be swallowed. */
const SUPPRESS_CLICK_MS = 300

/** An image point to put back under the pointer once a zoom has rendered (design D3). */
interface Anchor {
  fractionX: number
  fractionY: number
  pointerX: number
  pointerY: number
  target: number
  element: HTMLElement
  contentKey: string | undefined
}

interface Drag {
  pointerId: number
  startX: number
  startY: number
  scrollLeft: number
  scrollTop: number
  moved: boolean
}

/** What a bound scroller shares with the hook: its latest options and its pending zoom. */
interface Session {
  options: RefObject<PanZoomOptions>
  /** The zoom the latest event asked for, which may not have rendered yet. */
  target: RefObject<number>
  anchor: RefObject<Anchor | null>
}

/** Safari's pinch events, which carry a scale instead of a wheel delta. */
interface GestureEvent extends UIEvent {
  scale: number
  clientX: number
  clientY: number
}

/**
 * Zooms a scroller with the wheel or a pinch around the pointer, and pans it by dragging with the
 * mouse. The scroller's first child is the content that zooms. Its `data-pan` attribute is
 * `ready` while it can be dragged and `dragging` during a pan, for the cursor.
 */
export function usePanZoom(options: PanZoomOptions): (element: HTMLElement | null) => () => void {
  const latest = useRef(options)
  const target = useRef(options.zoom)
  const anchor = useRef<Anchor | null>(null)
  const scroller = useRef<HTMLElement | null>(null)
  const { zoom, contentKey, alsoRef, disabled = false } = options

  useLayoutEffect(() => {
    latest.current = options
  })

  useLayoutEffect(() => {
    const pending = anchor.current
    anchor.current = null
    target.current = zoom
    const element = scroller.current
    if (!element) {
      return
    }
    const anchored =
      pending?.element === element && pending.target === zoom && pending.contentKey === contentKey
    if (anchored) {
      applyAnchor(element, pending)
    }
    // A zoom changes whether the content can be dragged before the pointer next moves.
    showPanCursor(element, element.dataset.pan === 'dragging', disabled)
  }, [zoom, contentKey, disabled])

  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) {
        return () => undefined
      }
      scroller.current = element
      const otherCleanup = alsoRef?.(element)
      const unbind = bindPanZoom(element, { options: latest, target, anchor })
      return () => {
        unbind()
        if (typeof otherCleanup === 'function') {
          otherCleanup()
        } else {
          alsoRef?.(null)
        }
        if (anchor.current?.element === element) {
          anchor.current = null
        }
        if (scroller.current === element) {
          scroller.current = null
        }
      }
    },
    [alsoRef],
  )
}

function content(element: HTMLElement): HTMLElement | null {
  const child = element.firstElementChild
  return child instanceof HTMLElement ? child : null
}

/** A point relative to the scroller's visible area, its scrollbars excluded. */
function clientPoint(element: HTMLElement, x: number, y: number) {
  const box = element.getBoundingClientRect()
  return { x: x - box.left - element.clientLeft, y: y - box.top - element.clientTop }
}

function overStage(element: HTMLElement, x: number, y: number) {
  const point = clientPoint(element, x, y)
  return (
    point.x >= 0 && point.y >= 0 && point.x < element.clientWidth && point.y < element.clientHeight
  )
}

function overflows(element: HTMLElement) {
  return element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight
}

/** On the stage and off any scrollbar, including overlay scrollbars that take no space. */
function inDragArea(element: HTMLElement, x: number, y: number) {
  if (!overStage(element, x, y)) {
    return false
  }
  const point = clientPoint(element, x, y)
  const borders = 2 * element.clientLeft
  const overlayVertical =
    element.offsetWidth - element.clientWidth - borders === 0 &&
    element.scrollHeight > element.clientHeight
  const overlayHorizontal =
    element.offsetHeight - element.clientHeight - borders === 0 &&
    element.scrollWidth > element.clientWidth
  if (overlayVertical && point.x >= element.clientWidth - OVERLAY_SCROLLBAR_PX) {
    return false
  }
  return !(overlayHorizontal && point.y >= element.clientHeight - OVERLAY_SCROLLBAR_PX)
}

/** The hand over the scroller: closed while panning, open while the content can be dragged. */
function showPanCursor(element: HTMLElement, dragging: boolean, disabled: boolean) {
  let pan: string | undefined
  if (dragging) {
    pan = 'dragging'
  } else if (!disabled && overflows(element)) {
    pan = 'ready'
  }
  if (element.dataset.pan === pan) {
    return
  }
  if (pan) {
    element.dataset.pan = pan
  } else {
    delete element.dataset.pan
  }
}

function anchorAt(
  element: HTMLElement,
  x: number,
  y: number,
  target: number,
  contentKey: string | undefined,
): Anchor | null {
  const zoomed = content(element)
  if (!zoomed) {
    return null
  }
  const box = zoomed.getBoundingClientRect()
  const point = clientPoint(element, x, y)

  const fraction = (offset: number, size: number) =>
    size > 0 ? Math.min(1, Math.max(0, offset / size)) : 0.5

  return {
    fractionX: fraction(x - box.left, box.width),
    fractionY: fraction(y - box.top, box.height),
    pointerX: point.x,
    pointerY: point.y,
    target,
    element,
    contentKey,
  }
}

function applyAnchor(element: HTMLElement, pending: Anchor) {
  const zoomed = content(element)
  if (!zoomed) {
    return
  }
  const stage = element.getBoundingClientRect()
  const box = zoomed.getBoundingClientRect()
  element.scrollLeft = anchorScroll({
    fraction: pending.fractionX,
    pointer: pending.pointerX,
    contentStart: box.left - stage.left - element.clientLeft + element.scrollLeft,
    contentSize: box.width,
    maxScroll: element.scrollWidth - element.clientWidth,
  })
  element.scrollTop = anchorScroll({
    fraction: pending.fractionY,
    pointer: pending.pointerY,
    contentStart: box.top - stage.top - element.clientTop + element.scrollTop,
    contentSize: box.height,
    maxScroll: element.scrollHeight - element.clientHeight,
  })
}

function bindPanZoom(element: HTMLElement, session: Session): () => void {
  const unwatch = watchWheelGestures()
  const unbindWheel = bindWheel(element, session)
  const unbindDrag = bindDrag(element, session)
  return () => {
    unbindDrag()
    unbindWheel()
    unwatch()
  }
}

/** Zooms to `next` around a pointer, anchoring the image point under it. */
function zoomAround(element: HTMLElement, session: Session, next: number, x: number, y: number) {
  const options = session.options.current
  const current = session.target.current
  const settled = settle(next, options.range)
  if (settled === current) {
    return
  }
  session.anchor.current = anchorAt(element, x, y, settled, options.contentKey)
  session.target.current = settled
  options.onZoom(settled)
}

function bindWheel(element: HTMLElement, session: Session): () => void {
  // Identifies this scroller as a gesture's owner; replaced scrollers never inherit a gesture.
  const token = {}
  let safariPinch: { scale: number } | null = null
  let releaseTimer: ReturnType<typeof setTimeout> | undefined

  function pixels(delta: number, deltaMode: number) {
    return wheelDelta(delta, deltaMode, element.clientHeight)
  }

  // While this scroller owns a gesture, a window listener carries it on after the pointer leaves
  // the stage. It goes once the gesture ends, so page scrolling never waits on it otherwise.
  function holdGesture() {
    addEventListener('wheel', handleWindowWheel, { passive: false })
    clearTimeout(releaseTimer)
    releaseTimer = setTimeout(releaseGesture, GESTURE_GAP_MS)
  }

  function releaseGesture() {
    clearTimeout(releaseTimer)
    removeEventListener('wheel', handleWindowWheel)
  }

  function applyWheel(event: WheelEvent) {
    const options = session.options.current
    if (options.disabled) {
      return
    }
    markHandled(event)
    if (event.cancelable) {
      event.preventDefault()
    }
    if (event.deltaX === 0 && event.deltaY === 0) {
      return
    }
    holdGesture()
    const deltaY = pixels(event.deltaY, event.deltaMode)
    const next = wheelZoom(session.target.current, deltaY, options.range)
    zoomAround(element, session, next, event.clientX, event.clientY)
  }

  function choosesPreview(event: WheelEvent) {
    const options = session.options.current
    const deltaX = pixels(event.deltaX, event.deltaMode)
    const deltaY = pixels(event.deltaY, event.deltaMode)
    const forward = deltaY < 0
    const scrollRange = element.scrollHeight - element.clientHeight
    const room = forward ? element.scrollTop > 0 : element.scrollTop < scrollRange - 1
    const owner = wheelOwner({
      originOverStage: event.cancelable && overStage(element, event.clientX, event.clientY),
      altOrMeta: event.altKey || event.metaKey,
      ctrl: event.ctrlKey,
      horizontal: isHorizontal(deltaX, deltaY, event.shiftKey),
      forward,
      atFloor: session.target.current <= options.range.min,
      room,
    })
    return owner === 'preview'
  }

  function handleWindowWheel(event: WheelEvent) {
    startsGesture(event)
    if (!ownsGesture(token)) {
      releaseGesture()
      return
    }
    if (!wasHandled(event)) {
      applyWheel(event)
    }
  }

  function handleWheel(event: WheelEvent) {
    if (session.options.current.disabled) {
      return
    }
    const isNew = startsGesture(event)
    if (safariPinch && event.ctrlKey) {
      // Safari's own pinch events zoom; this twin only needs to stop the page zooming.
      markHandled(event)
      if (event.cancelable) {
        event.preventDefault()
      }
      return
    }
    if (isNew && choosesPreview(event)) {
      claimGesture(token)
    }
    if (ownsGesture(token)) {
      applyWheel(event)
    }
  }

  function handleGestureStart(event: Event) {
    if (session.options.current.disabled) {
      return
    }
    event.preventDefault()
    safariPinch = { scale: 1 }
  }

  function handleGestureChange(event: Event) {
    if (!safariPinch) {
      return
    }
    if (session.options.current.disabled) {
      safariPinch = null
      return
    }
    event.preventDefault()
    const gesture = event as GestureEvent
    const factor = gesture.scale / safariPinch.scale
    safariPinch.scale = gesture.scale
    const next = session.target.current * factor
    zoomAround(element, session, next, gesture.clientX, gesture.clientY)
  }

  function handleGestureEnd() {
    safariPinch = null
  }

  element.addEventListener('wheel', handleWheel, { passive: false })
  element.addEventListener('gesturestart', handleGestureStart)
  element.addEventListener('gesturechange', handleGestureChange)
  element.addEventListener('gestureend', handleGestureEnd)
  return () => {
    element.removeEventListener('wheel', handleWheel)
    element.removeEventListener('gesturestart', handleGestureStart)
    element.removeEventListener('gesturechange', handleGestureChange)
    element.removeEventListener('gestureend', handleGestureEnd)
    releaseGesture()
  }
}

function bindDrag(element: HTMLElement, session: Session): () => void {
  let drag: Drag | null = null
  let suppressClickSince: number | null = null

  function showCursor() {
    showPanCursor(element, drag?.moved === true, session.options.current.disabled === true)
  }

  function endDrag() {
    if (drag?.moved && element.hasPointerCapture(drag.pointerId)) {
      element.releasePointerCapture(drag.pointerId)
    }
    drag = null
    showCursor()
  }

  function handlePointerDown(event: PointerEvent) {
    suppressClickSince = null
    endDrag()
    const pannable =
      !session.options.current.disabled &&
      event.pointerType === 'mouse' &&
      event.button === 0 &&
      overflows(element) &&
      inDragArea(element, event.clientX, event.clientY)
    if (!pannable) {
      return
    }
    // Not prevented: a still press stays an ordinary press, and focuses the stage.
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
      moved: false,
    }
  }

  function handlePointerMove(event: PointerEvent) {
    if (!drag) {
      if (event.pointerType === 'mouse') {
        showCursor()
      }
      return
    }
    if (event.pointerId !== drag.pointerId) {
      return
    }
    // A release the page never saw (a context menu, another window) or a preview with nothing
    // left to show ends the drag rather than panning with no button held.
    const released = (event.buttons & 1) === 0
    if (released || session.options.current.disabled) {
      endDrag()
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
        return
      }
      drag.moved = true
      element.setPointerCapture(drag.pointerId)
      showCursor()
    }
    element.scrollLeft = drag.scrollLeft - dx
    element.scrollTop = drag.scrollTop - dy
  }

  function handlePointerUp(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return
    }
    if (drag.moved) {
      suppressClickSince = event.timeStamp
    }
    endDrag()
  }

  function handlePointerCancel(event: PointerEvent) {
    if (drag && event.pointerId === drag.pointerId) {
      endDrag()
    }
  }

  function handleSelectStart(event: Event) {
    if (drag) {
      event.preventDefault()
    }
  }

  function handleClick(event: MouseEvent) {
    const since = suppressClickSince
    suppressClickSince = null
    if (since !== null && event.timeStamp - since <= SUPPRESS_CLICK_MS) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  element.addEventListener('pointerdown', handlePointerDown)
  // The window keeps moves and releases that land outside the stage before capture starts.
  addEventListener('pointermove', handlePointerMove)
  addEventListener('pointerup', handlePointerUp)
  addEventListener('pointercancel', handlePointerCancel)
  element.addEventListener('lostpointercapture', handlePointerCancel)
  element.addEventListener('selectstart', handleSelectStart)
  element.addEventListener('click', handleClick, { capture: true })
  element.addEventListener('contextmenu', endDrag)
  addEventListener('blur', endDrag)
  // A replaced scroller shows its hand at once, not at the pointer's next move.
  showCursor()
  return () => {
    element.removeEventListener('contextmenu', endDrag)
    removeEventListener('blur', endDrag)
    endDrag()
    delete element.dataset.pan
    element.removeEventListener('pointerdown', handlePointerDown)
    removeEventListener('pointermove', handlePointerMove)
    removeEventListener('pointerup', handlePointerUp)
    removeEventListener('pointercancel', handlePointerCancel)
    element.removeEventListener('lostpointercapture', handlePointerCancel)
    element.removeEventListener('selectstart', handleSelectStart)
    element.removeEventListener('click', handleClick, { capture: true })
  }
}
