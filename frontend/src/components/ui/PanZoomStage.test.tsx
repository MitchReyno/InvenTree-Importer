import { act, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { Size } from '#/media/photo-frame'
import {
  boundedTransform,
  clampPosition,
  panStep,
  startPlacement,
  stepZoom,
  type Transform,
} from '#/media/zoom'
import { latestLibrary, libraries, type LibraryStub, type StubCall } from '#/test/pan-zoom-library'

import { PanZoomStage, type PanZoomHandle } from './PanZoomStage'

vi.mock('react-zoom-pan-pinch', () => import('#/test/pan-zoom-library'))

const RANGE = { min: 1, max: 3 }
const LEVELS = [1, 1.5, 2, 2.5, 3]
const STAGE = { width: 500, height: 400 }
const LANDSCAPE = { width: 500, height: 375 }
const DOCUMENT = { width: 500, height: 1290 }
const GAP = 200

// jsdom has no layout: the stage is 500 × 400 at the page's top left.
const restorers: (() => void)[] = []

function stubLayout() {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  const rect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')

  const isStage = (element: Element) => element.hasAttribute('data-pan-zoom-stage')

  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isStage(this) ? STAGE.width : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isStage(this) ? STAGE.height : 0
    },
  })
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: Element) {
      const size = isStage(this) ? STAGE : { width: 0, height: 0 }
      return DOMRect.fromRect({ x: 0, y: 0, ...size })
    },
  })
  restorers.push(() => {
    restore(HTMLElement.prototype, 'clientWidth', width)
    restore(HTMLElement.prototype, 'clientHeight', height)
    restore(Element.prototype, 'getBoundingClientRect', rect)
  })
}

/** Puts a property back as it was, deleting it where it was inherited. */
function restore(owner: object, name: string, original: PropertyDescriptor | undefined) {
  if (original) {
    Object.defineProperty(owner, name, original)
  } else {
    Reflect.deleteProperty(owner, name)
  }
}

let clock = 1_000_000

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  })
  stubLayout()
  libraries.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  for (const restore of restorers.splice(0)) {
    restore()
  }
})

interface WheelOptions {
  deltaX?: number
  deltaY?: number
  ctrlKey?: boolean
  shiftKey?: boolean
  cancelable?: boolean
  /** Milliseconds since the previous wheel event; 200 or more starts a new gesture. */
  gap?: number
  x?: number
  y?: number
}

/** Dispatches a wheel event after `gap` ms of time, as the tracker and the timers see it. */
function wheel(target: Element, options: WheelOptions = {}): WheelEvent {
  const gap = options.gap ?? 16
  act(() => {
    vi.advanceTimersByTime(gap)
  })
  clock += gap
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: options.cancelable ?? true,
    deltaX: options.deltaX ?? 0,
    deltaY: options.deltaY ?? 0,
    ctrlKey: options.ctrlKey ?? false,
    shiftKey: options.shiftKey ?? false,
    clientX: options.x ?? 250,
    clientY: options.y ?? 200,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

function gesture(type: string, scale: number, at = 0): Event {
  clock += 16
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    scale: { value: scale },
    clientX: { value: 250 },
    clientY: { value: 200 },
    timeStamp: { value: clock + at },
  })
  act(() => {
    stage().dispatchEvent(event)
  })
  return event
}

/** Runs the next animation frame, and the promise callbacks it leads to. */
async function nextFrame() {
  await wait(16)
}

async function wait(ms: number) {
  // Event time stamps follow the clock, as they do in a browser.
  clock += ms
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Lets the library's animation reach its final frame. */
async function finish() {
  await act(async () => {
    latestLibrary().finish()
    await Promise.resolve()
  })
}

function stage() {
  return screen.getByTestId('stage')
}

function picture() {
  return screen.getByRole('img')
}

function transformOf(library: LibraryStub): Transform {
  return { scale: library.state.scale, x: library.state.positionX, y: library.state.positionY }
}

/** Checks a library call's target against hand-worked numbers, to within rounding. */
function expectTarget(call: StubCall | undefined, target: Transform, duration: number) {
  expect(call?.kind).toBe('setTransform')
  expect(call?.duration).toBe(duration)
  expect(call?.target.scale).toBeCloseTo(target.scale, 9)
  expect(call?.target.positionX).toBeCloseTo(target.x, 9)
  expect(call?.target.positionY).toBeCloseTo(target.y, 9)
}

function asStub(transform: Transform) {
  return { scale: transform.scale, positionX: transform.x, positionY: transform.y }
}

interface Setup {
  content?: Size | null
  alignTop?: boolean
  disabled?: boolean
  contentKey?: string
}

function setup({
  content = LANDSCAPE,
  alignTop = false,
  disabled = false,
  contentKey = 'a',
}: Setup = {}) {
  const onZoom = vi.fn<(shown: number, atStart: boolean) => void>()
  const onSettle = vi.fn<(settled: number) => void>()
  const handle = createRef<PanZoomHandle>()

  function ui(props: Setup = {}) {
    return (
      <PanZoomStage
        ref={handle}
        label="Picture"
        role="group"
        tabIndex={0}
        range={RANGE}
        levels={LEVELS}
        content={props.content === undefined ? content : props.content}
        contentKey={props.contentKey ?? contentKey}
        alignTop={props.alignTop ?? alignTop}
        disabled={props.disabled ?? disabled}
        onResize={() => undefined}
        onZoom={onZoom}
        onSettle={onSettle}
        data-testid="stage"
      >
        <img alt="picture" />
      </PanZoomStage>
    )
  }

  const view = render(ui())
  const start = startPlacement(STAGE, content ?? LANDSCAPE, alignTop)
  act(() => {
    latestLibrary().start = asStub(start)
    latestLibrary().move(asStub(start))
  })
  return {
    ...view,
    onZoom,
    onSettle,
    handle,
    start,
    rerenderWith: (props: Setup) => view.rerender(ui(props)),
  }
}

/** Puts the picture at a transform, as a pan or pinch of the library's own would. */
function place(transform: Transform) {
  act(() => {
    latestLibrary().move(asStub(transform))
  })
}

describe('the wheel (design D2)', async () => {
  test('a plain wheel over a photo shown whole is the page’s: not prevented, never seen by the library', async () => {
    setup()
    const event = wheel(picture(), { deltaY: 100, gap: 1000 })
    expect(event.defaultPrevented).toBe(false)
    expect(latestLibrary().reached).toEqual([])
  })

  test('a plain wheel over a tall document pans it, and at its edge only a new gesture is the page’s', async () => {
    setup({ content: DOCUMENT, alignTop: true })
    const first = wheel(picture(), { deltaY: 100, gap: 1000 })
    expect(first.defaultPrevented).toBe(true)
    expect(latestLibrary().reached).toContain(first)
    // The library pans it to the bottom while the gesture goes on.
    place({ scale: 1, x: 0, y: STAGE.height - DOCUMENT.height })
    const sameGesture = wheel(picture(), { deltaY: 100 })
    expect(sameGesture.defaultPrevented).toBe(true)
    const newGesture = wheel(picture(), { deltaY: 100, gap: GAP })
    expect(newGesture.defaultPrevented).toBe(false)
    expect(latestLibrary().reached).not.toContain(newGesture)
    // A new forward gesture at the bottom can move, so it pans again.
    expect(wheel(picture(), { deltaY: -100, gap: GAP }).defaultPrevented).toBe(true)
  })

  test('shift turns a vertical wheel sideways, as the library does', async () => {
    setup()
    place({ scale: 2, x: 0, y: -175 })
    expect(wheel(picture(), { deltaY: 100, shiftKey: true, gap: 1000 }).defaultPrevented).toBe(true)
    expect(wheel(picture(), { deltaY: -100, shiftKey: true, gap: GAP }).defaultPrevented).toBe(
      false,
    )
  })

  test('a page gesture that enters the stage stays the page’s', async () => {
    setup({ content: DOCUMENT, alignTop: true })
    wheel(document.body, { deltaY: 100, gap: 1000 })
    const entering = wheel(picture(), { deltaY: 100 })
    expect(entering.defaultPrevented).toBe(false)
    expect(latestLibrary().reached).not.toContain(entering)
  })

  test('ctrl+wheel is ours at Fit in both directions: prevented, never the library’s', async () => {
    setup()
    for (const deltaY of [-50, 50]) {
      const event = wheel(picture(), { deltaY, ctrlKey: true, gap: 1000 })
      expect(event.defaultPrevented).toBe(true)
      expect(latestLibrary().reached).not.toContain(event)
    }
  })

  test('two ctrl+wheel events before a frame add up, applied once with a 1 ms animation', async () => {
    const { start } = setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 0 })
    expect(latestLibrary().calls).toEqual([])
    await nextFrame()
    // 100 px of travel is 1.2×; about (250, 200) from (0, 12.5) that is (−50, −25).
    expect(start).toEqual({ scale: 1, x: 0, y: 12.5 })
    expect(latestLibrary().calls).toHaveLength(1)
    expectTarget(latestLibrary().calls[0], { scale: 1.2, x: -50, y: -25 }, 1)
  })

  test('a notch between a frame’s zoom and the library applying it builds on that zoom', async () => {
    setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    await nextFrame()
    // The library hasn't applied the first target yet when the second notch arrives.
    expect(latestLibrary().state.scale).toBe(1)
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 0 })
    await nextFrame()
    expect(latestLibrary().calls).toHaveLength(2)
    expectTarget(latestLibrary().calls[1], { scale: 1.2, x: -50, y: -25 }, 1)
  })

  test('a button pressed before the frame discards the pending zoom and steps from the shown one', async () => {
    const { handle, start } = setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    act(() => handle.current?.step(1))
    await nextFrame()
    const target = boundedTransform(start, 1.5, { x: 250, y: 200 }, STAGE, LANDSCAPE, RANGE)
    expect(latestLibrary().calls).toEqual([
      { kind: 'setTransform', target: asStub(target), duration: 200 },
    ])
  })

  test('while a zoom gesture is ours, ctrl+wheel off the stage is prevented, until the gesture ends', async () => {
    setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    expect(wheel(document.body, { deltaY: -50, ctrlKey: true }).defaultPrevented).toBe(true)
    expect(wheel(document.body, { deltaY: -50, ctrlKey: true, gap: GAP }).defaultPrevented).toBe(
      false,
    )
  })

  test('a zoom gesture that strays off the stage and back settles once, when it ends', async () => {
    const { onSettle } = setup()
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 1000 })
    await nextFrame()
    await finish()
    for (let i = 0; i < 4; i += 1) {
      wheel(document.body, { deltaY: -20, ctrlKey: true, gap: 100 })
      await wait(1)
    }
    expect(onSettle).not.toHaveBeenCalled()
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 100 })
    await wait(GAP + 50)
    await finish()
    await wait(50)
    expect(onSettle).toHaveBeenCalledTimes(1)
  })

  test('a sideways notch keeps a ctrl+scroll open, so it settles once at its end', async () => {
    const { onSettle } = setup()
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 1000 })
    await nextFrame()
    await finish()
    wheel(picture(), { deltaX: 10, ctrlKey: true, gap: 150 })
    await wait(1)
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 150 })
    await nextFrame()
    await finish()
    expect(onSettle).not.toHaveBeenCalled()
    await wait(GAP + 50)
    expect(onSettle).toHaveBeenCalledTimes(1)
  })

  test('the holder lets go when the stage unmounts mid-gesture', async () => {
    const { unmount } = setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    unmount()
    expect(wheel(document.body, { deltaY: -50, ctrlKey: true }).defaultPrevented).toBe(false)
  })

  test('an event the browser won’t let us cancel is the page’s', async () => {
    setup()
    const event = wheel(picture(), { deltaY: -50, ctrlKey: true, cancelable: false, gap: 1000 })
    await nextFrame()
    expect(latestLibrary().calls).toEqual([])
    expect(latestLibrary().reached).not.toContain(event)
  })

  test('a disabled stage leaves every wheel to the page', async () => {
    setup({ disabled: true })
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 }).defaultPrevented).toBe(false)
    expect(latestLibrary().reached).toEqual([])
  })

  test('a ctrl+scroll spent by new content stays off the page after leaving the stage', () => {
    const { rerenderWith } = setup()
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 }).defaultPrevented).toBe(true)
    rerenderWith({ contentKey: 'b' })
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 150 }).defaultPrevented).toBe(true)
    // Past the first event's gap, but still within the gesture.
    expect(wheel(document.body, { deltaY: -50, ctrlKey: true, gap: 70 }).defaultPrevented).toBe(
      true,
    )
    // The first new gesture after it is the page's.
    expect(wheel(document.body, { deltaY: -50, ctrlKey: true, gap: 1000 }).defaultPrevented).toBe(
      false,
    )
  })

  test('a ctrl+scroll the stage owns stays off the page when its picture fails mid-gesture', () => {
    const { rerenderWith } = setup()
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 }).defaultPrevented).toBe(true)
    rerenderWith({ content: null, disabled: true })
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true }).defaultPrevented).toBe(true)
    // A new gesture over the failed picture is the page's.
    expect(wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 }).defaultPrevented).toBe(false)
  })
})

describe('Safari’s pinch (design D2)', async () => {
  test('zooms by the change in scale, and its ctrl+wheel twins never zoom again or reach the page', async () => {
    const { start } = setup()
    expect(gesture('gesturestart', 1).defaultPrevented).toBe(true)
    gesture('gesturechange', 1.5)
    const twin = wheel(picture(), { deltaY: -40, ctrlKey: true })
    const outsideTwin = wheel(document.body, { deltaY: -40, ctrlKey: true, gap: 0 })
    await nextFrame()
    const target = boundedTransform(start, 1.5, { x: 250, y: 200 }, STAGE, LANDSCAPE, RANGE)
    expect(latestLibrary().calls).toEqual([
      { kind: 'setTransform', target: asStub(target), duration: 1 },
    ])
    expect(twin.defaultPrevented).toBe(true)
    expect(outsideTwin.defaultPrevented).toBe(true)
    await finish()
    gesture('gestureend', 1.5)
    // A trailing twin just after the pinch is still ignored.
    const trailing = wheel(picture(), { deltaY: -40, ctrlKey: true, gap: 0 })
    await nextFrame()
    expect(trailing.defaultPrevented).toBe(true)
    expect(latestLibrary().calls).toHaveLength(1)
  })

  test('a trailing twin off the stage just after the pinch is prevented too', async () => {
    setup()
    gesture('gesturestart', 1)
    gesture('gesturechange', 1.2)
    gesture('gestureend', 1.2)
    const trailing = wheel(document.body, { deltaY: -40, ctrlKey: true, gap: 50 })
    expect(trailing.defaultPrevented).toBe(true)
  })

  test('a twin off the stage after a long pause in an open pinch is still prevented', async () => {
    setup()
    gesture('gesturestart', 1)
    gesture('gesturechange', 1.2)
    await wait(GAP + 100)
    const twin = wheel(document.body, { deltaY: -40, ctrlKey: true, gap: GAP + 100 })
    expect(twin.defaultPrevented).toBe(true)
  })

  test('a window blur ends a Safari pinch whose gestureend may never come', async () => {
    const { onSettle } = setup()
    gesture('gesturestart', 1)
    gesture('gesturechange', 1.2)
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    await nextFrame()
    await finish()
    await wait(GAP + 100)
    await nextFrame()
    expect(onSettle).toHaveBeenLastCalledWith(latestLibrary().state.scale)
    const later = wheel(document.body, { deltaY: -40, ctrlKey: true, gap: GAP + 100 })
    expect(later.defaultPrevented).toBe(false)
  })

  test('a twin that arrives before gesturestart zooms, and the pinch carries on from there', async () => {
    const { start } = setup()
    wheel(picture(), { deltaY: -40, ctrlKey: true, gap: 1000 })
    await nextFrame()
    await finish()
    const afterTwin = transformOf(latestLibrary())
    expect(afterTwin.scale).toBeGreaterThan(start.scale)
    gesture('gesturestart', 1)
    gesture('gesturechange', 1.2)
    await nextFrame()
    expect(latestLibrary().lastCall?.target.scale).toBeCloseTo(afterTwin.scale * 1.2, 6)
  })
})

describe('settling (design D3)', async () => {
  test('a ctrl+wheel gesture settles once, after its gap and the final frame', async () => {
    const { onSettle } = setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 100 })
    await nextFrame()
    await finish()
    expect(onSettle).not.toHaveBeenCalled()
    await wait(GAP)
    await nextFrame()
    expect(onSettle).toHaveBeenCalledTimes(1)
    expect(onSettle).toHaveBeenCalledWith(latestLibrary().state.scale)
  })

  test('a touch pinch settles when it stops', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    place({ scale: 2.2, x: -300, y: -200 })
    act(() => latestLibrary().fire('onPinchStop'))
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(2.2)
  })

  test('touchcancel ends the library’s pinch with a touchend, and settles it', async () => {
    const { onSettle } = setup()
    act(() => {
      latestLibrary().pinching = true
      latestLibrary().fire('onPinchStart')
    })
    place({ scale: 1.8, x: -200, y: -150 })
    act(() => {
      stage().dispatchEvent(new Event('touchcancel', { bubbles: true }))
    })
    await nextFrame()
    expect(latestLibrary().reached.map((event) => event.type)).toEqual(['touchend'])
    expect(latestLibrary().pinching).toBe(false)
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1.8)
  })

  test('the library’s double-click settles once its animation has finished', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onZoomStart'))
    place({ scale: 1.6, x: -150, y: -100 })
    act(() => latestLibrary().fire('onZoomStop'))
    // Not until the next frame, after the library's last one.
    expect(onSettle).not.toHaveBeenCalled()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1.6)
  })

  test('a double-click back to Fit, with the library’s inner reset pair, settles once', async () => {
    const { onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => {
      latestLibrary().fire('onZoomStart')
      latestLibrary().fire('onZoomStart')
    })
    place({ scale: 1, x: 0, y: 12.5 })
    act(() => {
      latestLibrary().fire('onZoomStop')
      latestLibrary().fire('onZoomStop')
    })
    await nextFrame()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('a ctrl+scroll begun during a double-click’s ease settles once, after the scroll ends', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onZoomStart'))
    place({ scale: 1.3, x: -75, y: -50 })
    // The wheel event lands, then the double-click's next frame, then our frame, then its stop.
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 1000 })
    place({ scale: 1.6, x: -150, y: -100 })
    await nextFrame()
    act(() => latestLibrary().fire('onZoomStop'))
    await nextFrame()
    await finish()
    expect(onSettle).not.toHaveBeenCalled()
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 50 })
    await nextFrame()
    await finish()
    expect(onSettle).not.toHaveBeenCalled()
    await wait(GAP + 50)
    expect(onSettle).toHaveBeenCalledTimes(1)
    expect(onSettle).toHaveBeenLastCalledWith(latestLibrary().state.scale)
  })

  test('Fit on a centred picture at its start runs the library’s reset pair and settles once', async () => {
    const { handle, onSettle } = setup()
    act(() => handle.current?.fit())
    expect(latestLibrary().calls).toEqual([
      { kind: 'resetTransform', target: latestLibrary().start, duration: 200 },
    ])
    await finish()
    await wait(200)
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('Fit pressed before a step’s first frame, at the library’s raw start, stops the step', async () => {
    const { handle, onSettle } = setup()
    const rawStart = { scale: 1, positionX: 0, positionY: 0 }
    act(() => {
      latestLibrary().start = rawStart
      latestLibrary().align(rawStart)
    })
    act(() => handle.current?.step(1))
    act(() => handle.current?.fit())
    expect(latestLibrary().animating).toBe(true)
    await finish()
    await nextFrame()
    expect(latestLibrary().state.scale).toBe(1)
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('a double-click inside Fit’s zoom pair settles where the double-click ends', async () => {
    const { handle, onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => handle.current?.fit())
    await finish()
    await wait(50)
    // The double-click starts before the library's timer closes Fit's pair, and ends after it.
    act(() => latestLibrary().fire('onZoomStart'))
    place({ scale: 2, x: -250, y: -175 })
    await wait(200)
    expect(onSettle).not.toHaveBeenCalled()
    act(() => latestLibrary().fire('onZoomStop'))
    await nextFrame()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(2)
  })

  test('Fit settles once, and its library zoom pair isn’t a new input', async () => {
    const { handle, onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => handle.current?.fit())
    expect(latestLibrary().lastCall?.kind).toBe('resetTransform')
    await finish()
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
    // The library's onZoomStop comes on a timer after the animation time.
    await wait(200)
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('an older input’s end doesn’t settle once a newer one has started', async () => {
    const { handle, onSettle } = setup()
    act(() => handle.current?.step(1))
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    // The wheel's frame cancels the button's animation, whose promise resolves early.
    await nextFrame()
    await finish()
    await nextFrame()
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
    // The wheel gesture's own end settles it, once.
    await wait(GAP)
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(latestLibrary().state.scale)
  })

  test('a ctrl+wheel gesture that goes on after a button press settles where it ends', async () => {
    const { handle, onSettle } = setup()
    wheel(picture(), { deltaY: -50, ctrlKey: true, gap: 1000 })
    await nextFrame()
    act(() => handle.current?.step(1))
    wheel(picture(), { deltaY: -50, ctrlKey: true })
    await nextFrame()
    await finish()
    await wait(GAP)
    await nextFrame()
    expect(onSettle).toHaveBeenLastCalledWith(latestLibrary().state.scale)
  })

  test('a pinch that goes on after a button press settles where it ends', async () => {
    const { handle, onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    place({ scale: 1.4, x: -100, y: -60 })
    act(() => handle.current?.step(1))
    await finish()
    place({ scale: 2.4, x: -350, y: -260 })
    act(() => latestLibrary().fire('onPinchStop'))
    await nextFrame()
    expect(onSettle).toHaveBeenLastCalledWith(2.4)
  })

  test('a double-click zoom that outlasts a cut-short pinch settles where it ends', async () => {
    const { onSettle } = setup()
    act(() => {
      latestLibrary().fire('onZoomStart')
      latestLibrary().pinching = true
      latestLibrary().fire('onPinchStart')
    })
    place({ scale: 1.3, x: -80, y: -40 })
    act(() => {
      stage().dispatchEvent(new Event('touchcancel', { bubbles: true }))
    })
    await nextFrame()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onZoomStop'))
    await nextFrame()
    expect(onSettle).toHaveBeenLastCalledWith(2)
  })

  test('a pan doesn’t settle anything', async () => {
    const { onSettle } = setup({ content: DOCUMENT, alignTop: true })
    act(() => latestLibrary().fire('onPanningStart'))
    place({ scale: 1, x: 0, y: -300 })
    act(() => latestLibrary().fire('onPanningStop'))
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
  })

  test('a zoom within half a percentage point of Fit snaps to Fit', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    // Inside the bounds at 100.3%, as a pinch leaves it: centred vertically.
    place({ scale: 1.003, x: -1, y: (400 - 375 * 1.003) / 2 })
    act(() => latestLibrary().fire('onPinchStop'))
    await nextFrame()
    expect(latestLibrary().lastCall).toEqual({
      kind: 'setTransform',
      target: asStub(startPlacement(STAGE, LANDSCAPE, false)),
      duration: 1,
    })
    // Published once the snap has run, not when it is asked for.
    expect(onSettle).not.toHaveBeenCalled()
    await finish()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('a snap a press cuts short settles where the picture was left', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    // Inside the bounds at 100.3%, as a pinch leaves it: centred vertically.
    place({ scale: 1.003, x: -1, y: (400 - 375 * 1.003) / 2 })
    act(() => latestLibrary().fire('onPinchStop'))
    await nextFrame()
    act(() => latestLibrary().fire('onPanningStart'))
    await nextFrame()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1.003)
  })

  test('a step whose animation the library drops without resolving still settles', async () => {
    const { handle, onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => handle.current?.step(1))
    // A drag's release drops the animation it overtook, and resolves it only on the next cancel.
    act(() => latestLibrary().drop())
    await nextFrame()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(2)
  })

  test('a ctrl+scroll during a drag zooms nothing, so the drag keeps its anchor', async () => {
    const { onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPanningStart'))
    const event = wheel(picture(), { deltaY: -100, ctrlKey: true, gap: 1000 })
    expect(event.defaultPrevented).toBe(true)
    await nextFrame()
    await wait(GAP + 50)
    expect(latestLibrary().calls).toEqual([])
    expect(onSettle.mock.calls.every(([zoom]) => zoom === 2)).toBe(true)
  })

  test('keys and buttons move nothing during a drag, whose anchor a transform of ours would break', () => {
    const { handle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPanningStart'))
    act(() => handle.current?.step(1))
    act(() => handle.current?.fit())
    // Kept from the page, since the picture could move that way.
    expect(fireEvent.keyDown(stage(), { key: 'ArrowLeft' })).toBe(false)
    expect(latestLibrary().calls).toEqual([])
  })

  test('a snap due during a drag waits for the drag to end', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    place({ scale: 2.997, x: -500, y: -300 })
    act(() => latestLibrary().fire('onPinchStop'))
    // Pressed before the snap's frame: the drag anchors at 299.7%.
    act(() => latestLibrary().fire('onPanningStart'))
    await nextFrame()
    await nextFrame()
    expect(latestLibrary().calls).toEqual([])
    expect(onSettle).not.toHaveBeenCalled()
    act(() => latestLibrary().fire('onPanningStop'))
    await nextFrame()
    expect(latestLibrary().lastCall?.target.scale).toBe(3)
    await finish()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(3)
  })

  test('a ctrl+scroll just after a scroll pan isn’t pulled back by the pan’s alignment', async () => {
    setup()
    place({ scale: 2, x: -500, y: -350 })
    wheel(picture(), { deltaY: -40, gap: 1000, x: 500, y: 400 })
    wheel(picture(), { deltaY: -100, ctrlKey: true, gap: 16, x: 500, y: 400 })
    await nextFrame()
    const target = latestLibrary().lastCall?.target
    expect(target?.positionX).toBeLessThan(-500)
    await finish()
    // The pan's alignment would have run 100 ms after it, against the bounds at 200%.
    await wait(150)
    await finish()
    expect(transformOf(latestLibrary())).toEqual({
      scale: target?.scale,
      x: target?.positionX,
      y: target?.positionY,
    })
  })

  test('a double-click back to Fit just after a scroll pan isn’t cut short by the pan’s alignment', async () => {
    const { onSettle } = setup()
    place({ scale: 2, x: -250, y: 0 })
    wheel(picture(), { deltaX: 40, gap: 1000 })
    act(() => latestLibrary().doubleClick('fit'))
    // Part-way to Fit, the picture is below the top bound the pan cached at 200%.
    act(() => latestLibrary().frame(0.5))
    await wait(150)
    await finish()
    await wait(GAP)
    await nextFrame()
    expect(transformOf(latestLibrary()).scale).toBe(1)
    expect(onSettle).toHaveBeenLastCalledWith(1)
  })

  test('a still release a quarter pixel past a bound aligns, and settles once aligned', async () => {
    const { onSettle } = setup()
    place({ scale: 2, x: 0.25, y: -175 })
    await nextFrame()
    await nextFrame()
    onSettle.mockClear()
    act(() => latestLibrary().fire('onPanningStart'))
    act(() => latestLibrary().fire('onPanningStop'))
    expect(latestLibrary().animating).toBe(true)
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
    await finish()
    await nextFrame()
    expect(transformOf(latestLibrary()).x).toBe(0)
  })

  test('a drag that starts before a ctrl+scroll’s frame drops that frame’s zoom', async () => {
    const { onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    wheel(picture(), { deltaY: -100, ctrlKey: true, gap: 1000 })
    act(() => latestLibrary().fire('onPanningStart'))
    await nextFrame()
    expect(latestLibrary().calls).toEqual([])
    act(() => latestLibrary().fire('onPanningStop'))
    await wait(GAP + 50)
    await nextFrame()
    expect(onSettle).toHaveBeenLastCalledWith(2)
    expect(onSettle.mock.calls.every(([zoom]) => zoom === 2)).toBe(true)
  })

  test('a pinch that ends during a long fling settles once the fling has ended', async () => {
    const { onSettle } = setup()
    act(() => latestLibrary().fire('onPinchStart'))
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPinchStop'))
    act(() => latestLibrary().fling({ scale: 2, positionX: -300, positionY: -175 }))
    // An 800 ms fling is about 100 frames at 120 Hz.
    for (let i = 0; i < 100; i += 1) {
      await nextFrame()
    }
    expect(onSettle).not.toHaveBeenCalled()
    await finish()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(2)
  })

  test('a run of one-pixel ctrl+wheel movements zooms from Fit', async () => {
    setup()
    for (let i = 0; i < 10; i += 1) {
      wheel(picture(), { deltaY: -1, ctrlKey: true, gap: i === 0 ? 1000 : 16 })
      await nextFrame()
    }
    expect(latestLibrary().lastCall?.target.scale).toBeCloseTo(1.0184, 4)
  })

  test('a wheel pan that cuts a step short settles where the step stopped', async () => {
    const { handle, onSettle } = setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => handle.current?.step(1))
    wheel(picture(), { deltaY: 40, gap: 1000 })
    expect(latestLibrary().animating).toBe(false)
    await nextFrame()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(2)
  })

  test('a ctrl+scroll begun on the last picture zooms nothing on the next, and settles nothing', async () => {
    const { onSettle, rerenderWith } = setup()
    wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 1000 })
    rerenderWith({ contentKey: 'b' })
    act(() => {
      latestLibrary().start = asStub(startPlacement(STAGE, LANDSCAPE, false))
      latestLibrary().move(latestLibrary().start)
    })
    const onStage = wheel(picture(), { deltaY: -20, ctrlKey: true, gap: 50 })
    const offStage = wheel(document.body, { deltaY: -20, ctrlKey: true, gap: 50 })
    expect(onStage.defaultPrevented).toBe(true)
    expect(offStage.defaultPrevented).toBe(true)
    await wait(GAP + 50)
    expect(latestLibrary().calls).toEqual([])
    expect(onSettle).not.toHaveBeenCalled()
  })

  test('a zoom in progress when the content loses its box doesn’t hold up the next one', async () => {
    const { handle, onSettle, rerenderWith } = setup()
    act(() => latestLibrary().doubleClick(asStub(startPlacement(STAGE, LANDSCAPE, false))))
    rerenderWith({ content: null })
    rerenderWith({ content: LANDSCAPE })
    onSettle.mockClear()
    act(() => handle.current?.step(1))
    await finish()
    await nextFrame()
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(1.5)
  })

  test('nothing settles after unmount', async () => {
    const { handle, onSettle, unmount } = setup()
    act(() => handle.current?.step(1))
    unmount()
    await nextFrame()
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
  })

  test('new content starts afresh: a zoom begun on the old picture never settles', async () => {
    const { handle, onSettle, rerenderWith } = setup()
    act(() => handle.current?.step(1))
    rerenderWith({ contentKey: 'b' })
    await nextFrame()
    await nextFrame()
    expect(onSettle).not.toHaveBeenCalled()
    expect(libraries).toHaveLength(2)
  })
})

describe('the shown zoom and the cursor', async () => {
  test('reports the shown zoom and whether the picture is where it started', async () => {
    const { onZoom } = setup({ content: DOCUMENT, alignTop: true })
    place({ scale: 1, x: 0, y: -300 })
    expect(onZoom).toHaveBeenLastCalledWith(1, false)
    place({ scale: 1, x: 0, y: 0 })
    expect(onZoom).toHaveBeenLastCalledWith(1, true)
    place({ scale: 2, x: -250, y: 0 })
    expect(onZoom).toHaveBeenLastCalledWith(2, false)
  })

  test('the library’s own placement counts, though its onTransform prop isn’t called for it', async () => {
    const { onZoom } = setup({ content: DOCUMENT, alignTop: true })
    act(() => latestLibrary().align({ scale: 1, positionX: 0, positionY: -445 }))
    expect(onZoom).toHaveBeenLastCalledWith(1, false)
    act(() => latestLibrary().align({ scale: 1, positionX: 0, positionY: 0 }))
    expect(onZoom).toHaveBeenLastCalledWith(1, true)
  })

  test('shows an open hand while the picture can move and a closed one during a drag', async () => {
    setup()
    expect(stage().dataset.pan).toBeUndefined()
    place({ scale: 2, x: -250, y: -175 })
    expect(stage().dataset.pan).toBe('ready')
    act(() => latestLibrary().fire('onPanningStart'))
    expect(stage().dataset.pan).toBe('dragging')
    act(() => latestLibrary().fire('onPanningStop'))
    expect(stage().dataset.pan).toBe('ready')
  })

  test('a wheel during a drag keeps the page still, and the library doesn’t pan by it', async () => {
    setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPanningStart'))
    const panStart = vi.spyOn(latestLibrary().props, 'onPanningStart')
    const event = wheel(picture(), { deltaY: 40, gap: 1000 })
    expect(event.defaultPrevented).toBe(true)
    expect(panStart).not.toHaveBeenCalled()
    expect(stage().dataset.pan).toBe('dragging')
  })

  test('a plain wheel that moves the picture keeps the open hand', async () => {
    setup({ content: DOCUMENT, alignTop: true })
    expect(stage().dataset.pan).toBe('ready')
    wheel(picture(), { deltaY: 100, gap: 1000 })
    expect(latestLibrary().reached).toHaveLength(1)
    await wait(GAP + 50)
    expect(stage().dataset.pan).toBe('ready')
  })

  test('a window blur mid-drag opens the hand, as the library ends the pan without its stop', async () => {
    setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPanningStart'))
    expect(stage().dataset.pan).toBe('dragging')
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    await nextFrame()
    expect(stage().dataset.pan).toBe('ready')
  })

  test('a pinch that starts during a one-finger pan ends the closed hand', async () => {
    setup()
    place({ scale: 2, x: -250, y: -175 })
    act(() => latestLibrary().fire('onPanningStart'))
    act(() => latestLibrary().fire('onPinchStart'))
    expect(stage().dataset.pan).toBe('ready')
  })

  test('a tap’s touchend is prevented, so its emulated mouse events never reach the library', async () => {
    setup()
    const end = new Event('touchend', { bubbles: true, cancelable: true })
    act(() => {
      picture().dispatchEvent(end)
    })
    expect(end.defaultPrevented).toBe(true)
  })

  test('a press on the picture focuses the stage, which the library’s prevented press wouldn’t', async () => {
    setup()
    fireEvent.mouseDown(picture(), { button: 0 })
    expect(stage()).toHaveFocus()
  })
})

describe('buttons and keys (design D4, D5)', async () => {
  test('+ steps from any zoom to the next level around the centre, eased', async () => {
    const { handle } = setup()
    const from = boundedTransform(
      startPlacement(STAGE, LANDSCAPE, false),
      1.72,
      { x: 100, y: 100 },
      STAGE,
      LANDSCAPE,
      RANGE,
    )
    place(from)
    act(() => handle.current?.step(1))
    const target = boundedTransform(
      from,
      stepZoom(1.72, LEVELS, 1),
      { x: 250, y: 200 },
      STAGE,
      LANDSCAPE,
      RANGE,
    )
    expect(latestLibrary().lastCall).toEqual({
      kind: 'setTransform',
      target: asStub(target),
      duration: 200,
    })
    expect(target.scale).toBe(2)
  })

  test('a second press during an eased step steps on from its target', async () => {
    const { handle } = setup()
    act(() => handle.current?.step(1))
    // Shown partway through the ease, still below 150%.
    place({ scale: 1.2, x: -50, y: -30 })
    act(() => handle.current?.step(1))
    expect(latestLibrary().lastCall?.target.scale).toBe(2)
    await finish()
    act(() => handle.current?.step(-1))
    expect(latestLibrary().lastCall?.target.scale).toBe(1.5)
  })

  test('Fit resets to the starting placement', async () => {
    const { handle } = setup({ content: DOCUMENT, alignTop: true })
    place({ scale: 1, x: 0, y: -400 })
    act(() => handle.current?.fit())
    expect(latestLibrary().lastCall).toEqual({
      kind: 'resetTransform',
      target: asStub(startPlacement(STAGE, DOCUMENT, true)),
      duration: 200,
    })
  })

  test('arrow keys pan where the picture can move, and are left alone where it can’t', async () => {
    setup()
    place({ scale: 2, x: -250, y: -175 })
    expect(fireEvent.keyDown(stage(), { key: 'ArrowDown' })).toBe(false)
    expect(latestLibrary().lastCall).toEqual({
      kind: 'setTransform',
      target: asStub(panStep({ scale: 2, x: -250, y: -175 }, { x: 0, y: 1 }, STAGE, LANDSCAPE)),
      duration: 150,
    })
    await finish()
    place({ scale: 2, x: 0, y: -175 })
    const calls = latestLibrary().calls.length
    expect(fireEvent.keyDown(stage(), { key: 'ArrowLeft' })).toBe(true)
    expect(latestLibrary().calls).toHaveLength(calls)
  })

  test('at Fit no arrow is handled, so the page or the dialog can use it', async () => {
    setup()
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      expect(fireEvent.keyDown(stage(), { key })).toBe(true)
    }
    expect(latestLibrary().calls).toEqual([])
  })

  test('+, − and 0 step and fit; keys from inside the stage, or with ctrl, are ignored', async () => {
    setup()
    expect(fireEvent.keyDown(stage(), { key: '+' })).toBe(false)
    expect(latestLibrary().lastCall?.target.scale).toBe(1.5)
    await finish()
    expect(fireEvent.keyDown(stage(), { key: '0' })).toBe(false)
    expect(latestLibrary().lastCall?.kind).toBe('resetTransform')
    await finish()
    expect(fireEvent.keyDown(stage(), { key: '+' })).toBe(false)
    await finish()
    expect(fireEvent.keyDown(stage(), { key: '-' })).toBe(false)
    expect(latestLibrary().lastCall?.target.scale).toBe(1)
    const calls = latestLibrary().calls.length
    expect(fireEvent.keyDown(picture(), { key: '+' })).toBe(true)
    expect(fireEvent.keyDown(stage(), { key: '+', ctrlKey: true })).toBe(true)
    expect(latestLibrary().calls).toHaveLength(calls)
  })
})

// TODO(#730): checks only the owned side of D2's wheel rule, sends no still wheels, accepts no settle.
describe('seeded random sequences', () => {
  const SEEDS = Array.from({ length: 20 }, (_, index) => 20261211 + index)

  test.each(SEEDS)(
    'seed %i keeps the range, settles only what is applied, and never mid-input',
    async (seed) => {
      let state = seed >>> 0

      function nextInt(max: number) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        // The high bits: the low bits of this generator repeat every few calls.
        return Math.floor((state / 2 ** 32) * max)
      }

      const { handle, onSettle, rerenderWith } = setup()
      // Each settle against the scale the library had applied when it was published.
      const published: { settled: number; applied: number }[] = []
      onSettle.mockImplementation((settled) => {
        published.push({ settled, applied: latestLibrary().state.scale })
      })
      const log: string[] = []
      let pinching = false
      let panning = false
      // Our calls to the library when the drag under way began.
      let callsAtDrag = 0
      let safariOpen = false
      let key = 0
      // Settles before this index belong to content that has gone.
      let settledFrom = 0
      // The window's wheel gesture as `media/wheel-gesture.ts` groups it, and whether the stage owns
      // it: null near a Safari pinch, whose twins the model doesn't follow.
      let lastWheelAt = Number.NEGATIVE_INFINITY
      let lastWheelCtrl = false
      let ownsCtrl: boolean | null = false
      let safariAt = Number.NEGATIVE_INFINITY
      // Clear of the last test's gesture, which the window's tracker still remembers.
      clock += 1000

      /**
       * Sends a wheel and checks D2's ownership rule: every later event of a ctrl gesture the stage
       * owns is kept from the page, on the stage or off it, while its content is live, gone or failed.
       */
      function sendWheel(target: Element, options: WheelOptions, stageLive = true) {
        const at = clock + (options.gap ?? 16)
        const ctrl = options.ctrlKey === true
        const isNew = at - lastWheelAt >= GAP || ctrl !== lastWheelCtrl
        const nearSafari = safariOpen || at - safariAt < 2 * GAP
        const event = wheel(target, options)
        lastWheelAt = at
        lastWheelCtrl = ctrl
        if (!ctrl) {
          return
        }
        if (nearSafari) {
          ownsCtrl = null
        } else if (isNew) {
          ownsCtrl = stageLive && target !== document.body
        } else if (ownsCtrl === true) {
          expect(event.defaultPrevented).toBe(true)
        }
      }

      function libraryZoomTo(scale: number) {
        const from = transformOf(latestLibrary())
        place(
          boundedTransform(
            from,
            scale,
            { x: nextInt(500), y: nextInt(400) },
            STAGE,
            LANDSCAPE,
            RANGE,
          ),
        )
      }

      /** Ends every open gesture and lets every timer, frame and animation run out. */
      async function quiesce() {
        if (safariOpen) {
          safariOpen = false
          gesture('gestureend', 1)
          safariAt = clock
        }
        if (pinching) {
          pinching = false
          act(() => latestLibrary().fire('onPinchStop'))
        }
        if (panning) {
          panning = false
          act(() => latestLibrary().fire('onPanningStop'))
        }
        for (let round = 0; round < 4; round += 1) {
          await finish()
          await wait(GAP)
          await nextFrame()
        }
      }

      /** Shows the stage's content again at its start: new content when `fresh`, else the same. */
      function showContent(fresh: boolean) {
        if (fresh) {
          key += 1
        }
        pinching = false
        panning = false
        safariOpen = false
        rerenderWith({ contentKey: `content-${key}` })
        act(() => {
          latestLibrary().start = asStub(startPlacement(STAGE, LANDSCAPE, false))
          latestLibrary().move(latestLibrary().start)
        })
        settledFrom = onSettle.mock.calls.length
      }

      const steps: (() => Promise<void> | void)[] = [
        () => {
          const deltaY = [-120, -40, 40, 120][nextInt(4)]
          const gap = [0, 16, 100, 150, 250][nextInt(5)]
          const off = nextInt(4) === 0
          log.push(`ctrl-wheel ${deltaY} after ${gap}${off ? ' off the stage' : ''}`)
          sendWheel(off ? document.body : picture(), {
            deltaY,
            ctrlKey: true,
            gap,
            x: nextInt(500),
            y: nextInt(400),
          })
        },
        () => {
          const gap = [16, 250][nextInt(2)]
          log.push(`wheel after ${gap}`)
          sendWheel(nextInt(4) === 0 ? document.body : picture(), {
            deltaY: nextInt(2) ? 60 : -60,
            gap,
          })
        },
        () => {
          log.push('safari pinch')
          safariAt = clock
          gesture('gesturestart', 1)
          gesture('gesturechange', [0.6, 1.4, 2.2][nextInt(3)])
          if (nextInt(2)) {
            gesture('gestureend', 1)
            safariOpen = false
          } else {
            // Left open until a later end, as a long pinch is.
            log.push('(left open)')
            safariOpen = true
          }
        },
        () => {
          log.push('safari end')
          gesture('gestureend', 1)
          safariAt = clock
          safariOpen = false
        },
        () => {
          log.push('library pinch')
          if (!pinching) {
            pinching = true
            // A second finger ends a pan without its stop (2394–2403).
            panning = false
            act(() => latestLibrary().fire('onPinchStart'))
          }
          // A third of pinches stop just short of an end, where the settle snaps.
          libraryZoomTo([1.003, 2.997][nextInt(6)] ?? 1 + nextInt(2001) / 1000)
        },
        () => {
          log.push('library pinch stop')
          if (pinching) {
            pinching = false
            act(() => latestLibrary().fire('onPinchStop'))
          }
        },
        () => {
          log.push('touchcancel')
          act(() => {
            latestLibrary().pinching = pinching
            stage().dispatchEvent(new Event('touchcancel', { bubbles: true }))
          })
          pinching = false
          panning = false
        },
        () => {
          log.push('double-click')
          const library = latestLibrary()
          const from = transformOf(library)
          const target =
            from.scale > 1.5
              ? 'fit'
              : asStub(
                  boundedTransform(
                    from,
                    2,
                    { x: nextInt(500), y: nextInt(400) },
                    STAGE,
                    LANDSCAPE,
                    RANGE,
                  ),
                )
          act(() => library.doubleClick(target))
        },
        async () => {
          log.push('window blur')
          act(() => {
            window.dispatchEvent(new Event('blur'))
          })
          panning = false
          // A blur ends a Safari pinch, whose gestureend may never come.
          safariOpen = false
          // The hand is read again on the next frame, after the library's own blur handler.
          await nextFrame()
        },
        () => {
          const progress = (1 + nextInt(9)) / 10
          log.push(`animation frame ${progress}`)
          act(() => latestLibrary().frame(progress))
        },
        () => {
          log.push('drag')
          if (!panning) {
            panning = true
            act(() => latestLibrary().fire('onPanningStart'))
            callsAtDrag = latestLibrary().calls.length
          }
          const from = transformOf(latestLibrary())
          // A drag stays inside the bounds: no padding with `centerZoomedOut`.
          const to = clampPosition(
            from.scale,
            from.x - nextInt(40),
            from.y - nextInt(40),
            STAGE,
            LANDSCAPE,
          )
          place({ ...from, ...to })
        },
        () => {
          log.push('drag end')
          if (panning) {
            panning = false
            act(() => latestLibrary().fire('onPanningStop'))
          }
        },
        () => {
          const direction = nextInt(2) ? 1 : -1
          log.push(`button ${direction}`)
          act(() => handle.current?.step(direction))
        },
        () => {
          log.push('Fit')
          act(() => handle.current?.fit())
        },
        () => {
          const name = ['ArrowLeft', 'ArrowDown', '+', '-', '0'][nextInt(5)]
          log.push(`key ${name}`)
          fireEvent.keyDown(stage(), { key: name })
        },
        async () => {
          log.push('frame')
          await nextFrame()
        },
        async () => {
          log.push('animation ends')
          await finish()
        },
        async () => {
          log.push('gap')
          await wait(GAP)
        },
        () => {
          log.push('new content')
          showContent(true)
        },
        () => {
          const gap = [0, 16, 250][nextInt(3)]
          log.push(`picture lost, ctrl-wheel after ${gap}, and back`)
          pinching = false
          panning = false
          safariOpen = false
          rerenderWith({ contentKey: `content-${key}`, content: null, disabled: true })
          sendWheel(picture(), { deltaY: -40, ctrlKey: true, gap }, false)
          showContent(false)
        },
        () => {
          // A ctrl+scroll that carries on while the picture changes or fails, the pointer drifting.
          const lost = nextInt(2) === 0
          log.push(`ctrl-wheel across ${lost ? 'a lost picture' : 'new content'}`)
          sendWheel(picture(), { deltaY: -40, ctrlKey: true, gap: [16, 250][nextInt(2)] })
          if (lost) {
            pinching = false
            panning = false
            safariOpen = false
            rerenderWith({ contentKey: `content-${key}`, content: null, disabled: true })
          } else {
            showContent(true)
          }
          for (let count = 1 + nextInt(3); count > 0; count -= 1) {
            const off = nextInt(2) === 0
            const gap = [16, 100, 150, 199][nextInt(4)]
            log.push(`then after ${gap}${off ? ' off the stage' : ''}`)
            sendWheel(off ? document.body : picture(), { deltaY: -40, ctrlKey: true, gap }, !lost)
          }
          if (lost) {
            showContent(false)
          }
        },
      ]

      try {
        for (let index = 0; index < 120; index += 1) {
          const settles = onSettle.mock.calls.length
          await steps[nextInt(steps.length)]()
          // The rule behind every settle: never while an input it can see is still under way.
          if (pinching || latestLibrary().doubleClicking || safariOpen) {
            expect(onSettle.mock.calls.length).toBe(settles)
          }
          const scale = latestLibrary().state.scale
          expect(scale).toBeGreaterThanOrEqual(RANGE.min)
          expect(scale).toBeLessThanOrEqual(RANGE.max)
          for (const { settled, applied } of published) {
            expect(settled).toBeCloseTo(applied, 6)
          }
          // Nothing of ours moves the picture under a drag's anchor.
          if (panning) {
            expect(latestLibrary().calls.length).toBe(callsAtDrag)
          }
          if (!panning) {
            expect(stage().dataset.pan).not.toBe('dragging')
          }
          if (index % 10 === 9) {
            log.push('quiet')
            await quiesce()
            const ours = onSettle.mock.calls.slice(settledFrom)
            if (ours.length > 0) {
              expect(ours[ours.length - 1][0]).toBe(latestLibrary().state.scale)
            }
          }
        }
      } catch (error) {
        throw new Error(`Seed ${seed} failed after [${log.join(', ')}]: ${String(error)}`, {
          cause: error,
        })
      }
    },
  )
})
