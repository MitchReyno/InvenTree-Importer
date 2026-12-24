/**
 * A stand-in for `react-zoom-pan-pinch` 4.4.0 in jsdom, which has no layout or animation frames
 * the library could use. It models only what `PanZoomStage` relies on, each behaviour citing the
 * library's `dist/index.esm.js` or the proof of fit's observations (design O1–O16):
 *
 * - every applied transform notifies `instance.onTransform` subscribers (`applyTransformation`,
 *   3264–3281; 3307–3313); only the first application of the raw state at initialisation skips
 *   the `onTransform` prop (3727), which `PanZoomStage` doesn't pass;
 * - it starts at the start placement: centred, or at the top with `initialPositionY: 'top'`
 *   (`centerOnInit`; design O2), unclamped (3245–3246);
 * - the bounds are `clampPosition`'s (`getBounds`, 231–250; `limitToBounds`, `centerZoomedOut`, no
 *   padding, 486) at the scale they were last calculated: at init (3339), a drag start (762), each
 *   pinch move (2427), a double-click zoom (855) and a wheel pan that starts a sequence, while no
 *   `wheelAnimationTimer` is pending (2342–2350); never by `setTransform` or `resetTransform`;
 * - `alignToBounds` animates back inside those bounds when the position is strictly outside one,
 *   to the clamped position rounded to two decimals, unless that equals the current position
 *   (`handleAlignToBounds`, 771–795; `handlePanToBounds`, 539–559): after a pan's release (821,
 *   847), a pinch stop (2454, before its callback) and when the `wheelAnimationTimer` fires,
 *   100 ms after the last accepted wheel pan (2358–2365);
 * - a plain wheel that reaches the wrapper counts as a pan and is prevented (`onWheelPanning`,
 *   2819–2849), though the stub doesn't move the content (see below);
 *   O4), firing `onPanningStart` with the wheel event and never its stop, which waits on the
 *   wheel zoom's `previousWheelEvent` (2177–2182, 2338–2377); a ctrl-wheel, or any wheel during
 *   a drag, isn't panned (`isWheelPanningAllowed`, 2072–2097), and a wheel with no delta is
 *   prevented without a pan start (2828–2835);
 * - `setTransform` animates to its target without clamping it (1418–1431) and returns a promise
 *   that resolves after the final frame (`handleSetupAnimation`, 123–162); while disabled it
 *   resolves at once and changes nothing (1424–1427); frames interpolate scale and position
 *   linearly (204–207), so an interrupted animation can leave the position outside the bounds;
 * - a new animation cancels the running one, whose promise resolves at once (110–121; O10);
 * - `resetTransform` animates to the start clamped to the bounds at scale 1 (1286–1292), firing
 *   `onZoomStart`, and `onZoomStop` on a timer once its animation time has passed, even when the
 *   animation is cancelled first (`runZoomAnimation`, 1107–1124). It resolves at once with no
 *   events only from the raw initial state, scale 1 at (0, 0) (`createState`, 1039–1053; 1293–1297);
 * - a double-click fires `onZoomStart` and `onZoomStop` 200 ms later (2471, 2461), and is ignored
 *   while that timer runs (2483–2491); it zooms in with a 200 ms animation of its own (2519), or
 *   toggles back to Fit through `resetTransform`, which adds that reset's pair;
 * - a pan start cancels the running animation, resolving its promise (`onPanningStart`, 2853–2882);
 *   a release more than 5 px from where the pan started drops it, keeping its promise to resolve at
 *   the next cancel, and a shorter one leaves it running (`handlePanningEnd`, 807–848;
 *   `CLICK_DISTANCE`, 459), each then aligning to the bounds; a window blur
 *   ends the pan with no `onPanningStop` (`handleWindowBlur`, 3110–3118); `isPanning` says
 *   whether a pan is under way;
 * - an accepted wheel pan with a delta cancels the running animation first (2338–2353, 2835);
 * - a `touchend` on the wrapper ends a pan and a pinch (`onTouchPanningStop`, 3083–3086), each
 *   stop firing only for a gesture under way (`onPanningStop`'s `isPanning`, 2913–2928); a pinch
 *   that starts during a pan ends the pan without its `onPanningStop` (`handlePinchStart`, 2394–2403), and
 *   cancels the running animation (2992–2994);
 * - unmounting cancels the animation and resolves its promise, and clears the double-click's stop
 *   timer (2608–2611, 2674–2679).
 *
 * A test decides when an animation advances (`frame`) or finishes (`finish`), and drives the
 * library's own gestures (`move`, `fire`, `doubleClick`, `fling`).
 *
 * Left out: a wheel pan doesn't move the content (2843–2846) and doesn't stop propagation (2831);
 * a test places the content itself. The order of events at the boundary with the library is
 * tested against the real 4.4.0 in `media/pan-zoom-controller.library.test.tsx`.
 */
import { act } from '@testing-library/react'
import {
  createContext,
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react'
import type {
  ReactZoomPanPinchProps,
  ReactZoomPanPinchRef,
  ReactZoomPanPinchContentRef,
} from 'react-zoom-pan-pinch'
import { clampPosition, startPlacement } from '#/media/zoom'

export interface StubTransform {
  scale: number
  positionX: number
  positionY: number
}

export interface StubCall {
  kind: 'setTransform' | 'resetTransform'
  target: StubTransform
  duration: number
}

type Callback = Exclude<
  {
    [K in keyof ReactZoomPanPinchProps]: K extends `on${string}` ? K : never
  }[keyof ReactZoomPanPinchProps],
  undefined
>

interface Animation {
  from: StubTransform
  target: StubTransform
  /** Ours from `setTransform` or `resetTransform`; the library's own have none. */
  resolve: (() => void) | null
}

const WHEEL_ALIGN_MS = 100
const DOUBLE_CLICK_MS = 200

export class LibraryStub {
  props: Omit<ReactZoomPanPinchProps, 'ref' | 'children'> = {}
  state: StubTransform & { previousScale: number } = {
    scale: 1,
    positionX: 0,
    positionY: 0,
    previousScale: 1,
  }
  /** Where `resetTransform` returns; the library resolves it from the sizes (`initialPosition*`). */
  start: StubTransform = { scale: 1, positionX: 0, positionY: 0 }
  calls: StubCall[] = []
  /** Every event that reached the library's wrapper, in order. */
  reached: Event[] = []
  wrapper: HTMLDivElement | null = null
  /** The content box `TransformComponent` was given. */
  content: { width: number; height: number } | null = null
  pinching = false
  panning = false
  private panStart: StubTransform | null = null
  mounted = true
  private subscribers = new Set<(state: StubTransform) => void>()
  private running: Animation | null = null
  /** A dropped animation's promise, which the next cancel resolves. */
  private dropped: (() => void) | null = null
  /** The library's `wheelAnimationTimer`, which a client may clear. */
  wheelAnimationTimer: ReturnType<typeof setTimeout> | null = null
  /** The scale the library's cached bounds were last calculated at. */
  private boundsScale = 1
  private doubleClickTimer: ReturnType<typeof setTimeout> | null = null

  readonly handle = {
    instance: this.instance(),
    setTransform: (x: number, y: number, scale: number, duration = 300) => {
      if (this.props.disabled) {
        return Promise.resolve()
      }
      return this.animate('setTransform', { scale, positionX: x, positionY: y }, duration)
    },
    resetTransform: (duration = 200) => this.reset(duration, true),
  } as unknown as ReactZoomPanPinchRef

  private reset(duration: number, ours: boolean): Promise<void> {
    const { scale, positionX, positionY } = this.state
    if (scale === 1 && positionX === 0 && positionY === 0) {
      return Promise.resolve()
    }
    this.fire('onZoomStart')
    setTimeout(() => {
      if (this.mounted) {
        this.fire('onZoomStop')
      }
    }, duration)
    const target = this.bounded({ ...this.start, scale: 1 })
    if (!ours) {
      this.startOwn(target)
      return Promise.resolve()
    }
    return this.animate('resetTransform', target, duration)
  }

  /** The stage and content sizes the library bounds against, once both are known. */
  private sizes() {
    const stage = this.wrapper?.parentElement
    if (!stage || !this.content) {
      return null
    }
    return {
      stage: { width: stage.clientWidth, height: stage.clientHeight },
      content: this.content,
    }
  }

  /** A transform's position clamped to the bounds calculated at `boundsScale`. */
  private bounded(transform: StubTransform, boundsScale = transform.scale): StubTransform {
    const sizes = this.sizes()
    if (!sizes) {
      return transform
    }
    const { x, y } = clampPosition(
      boundsScale,
      transform.positionX,
      transform.positionY,
      sizes.stage,
      sizes.content,
    )
    return { scale: transform.scale, positionX: x, positionY: y }
  }

  private recalculateBounds(scale = this.state.scale) {
    this.boundsScale = scale
  }

  /** Animates back inside the cached bounds when the position is outside them. */
  alignToBounds() {
    const { scale, positionX, positionY } = this.state
    const clamped = this.bounded({ scale, positionX, positionY }, this.boundsScale)

    const round = (value: number) => Math.round(value * 100) / 100

    const x = clamped.positionX === positionX ? positionX : round(clamped.positionX)
    const y = clamped.positionY === positionY ? positionY : round(clamped.positionY)
    if (x === positionX && y === positionY) {
      return
    }
    this.startOwn({ scale, positionX: x, positionY: y })
  }

  /** Whether the last double-click's stop timer is still running. */
  get doubleClicking() {
    return this.doubleClickTimer !== null
  }

  /** A double-click: zooms to `target`, or toggles back to Fit with `'fit'` (2458–2531). */
  doubleClick(target: StubTransform | 'fit') {
    if (this.doubleClickTimer !== null) {
      return
    }
    this.fire('onZoomStart')
    this.doubleClickTimer = setTimeout(() => {
      this.doubleClickTimer = null
      if (this.mounted) {
        this.fire('onZoomStop')
      }
    }, DOUBLE_CLICK_MS)
    if (target === 'fit') {
      void this.reset(DOUBLE_CLICK_MS, false)
    } else {
      this.recalculateBounds(target.scale)
      this.startOwn(target)
    }
  }

  private subscribe(callback: (state: StubTransform) => void) {
    this.subscribers.add(callback)
    return () => {
      this.subscribers.delete(callback)
    }
  }

  private instance() {
    const state = () => this.state

    const animation = () => (this.running ? () => undefined : null)

    const wrapper = () => this.wrapper

    const panning = () => this.panning

    const subscribe = (callback: (state: StubTransform) => void) => this.subscribe(callback)

    const getWheelTimer = () => this.wheelAnimationTimer

    const setWheelTimer = (timer: ReturnType<typeof setTimeout> | null) => {
      this.wheelAnimationTimer = timer
    }

    return {
      get wheelAnimationTimer() {
        return getWheelTimer()
      },
      set wheelAnimationTimer(timer: ReturnType<typeof setTimeout> | null) {
        setWheelTimer(timer)
      },
      get state() {
        return state()
      },
      get animation() {
        return animation()
      },
      get wrapperComponent() {
        return wrapper()
      },
      get isPanning() {
        return panning()
      },
      onTransform: subscribe,
    }
  }

  get animating() {
    return this.running !== null
  }

  /** The last call's target, or nothing. */
  get lastCall(): StubCall | undefined {
    return this.calls[this.calls.length - 1]
  }

  private animate(kind: StubCall['kind'], target: StubTransform, duration: number): Promise<void> {
    this.cancel()
    this.calls.push({ kind, target, duration })
    return new Promise((resolve) => {
      this.running = { from: { ...this.state }, target, resolve }
    })
  }

  private startOwn(target: StubTransform) {
    this.cancel()
    this.running = { from: { ...this.state }, target, resolve: null }
  }

  /** Cancels the running animation; its promise, and a dropped one's, resolve where it stopped. */
  cancel() {
    const running = this.running
    const dropped = this.dropped
    this.running = null
    this.dropped = null
    running?.resolve?.()
    dropped?.()
  }

  /** Starts an animation of the library's own, such as a fling; `finish` or `drop` ends it. */
  fling(target: StubTransform) {
    this.startOwn(target)
  }

  /** Drops the running animation, keeping its promise for the next cancel, as a release does. */
  drop() {
    const running = this.running
    this.running = null
    if (running?.resolve) {
      const earlier = this.dropped
      this.dropped = () => {
        earlier?.()
        running.resolve?.()
      }
    }
  }

  /** One frame of the running animation, `progress` of the way from where it started. */
  frame(progress: number) {
    const running = this.running
    if (!running) {
      return
    }
    const { from, target } = running

    const between = (a: number, b: number) => a + (b - a) * progress

    this.move({
      scale: between(from.scale, target.scale),
      positionX: between(from.positionX, target.positionX),
      positionY: between(from.positionY, target.positionY),
    })
  }

  /** Runs the animation to its final frame, as the library's last step does. */
  finish() {
    const running = this.running
    if (!running) {
      return
    }
    this.running = null
    this.move(running.target)
    running.resolve?.()
  }

  /** A frame of the library's own: a pan, a fling, a pinch or an alignment. */
  move(next: StubTransform) {
    this.state = { ...next, previousScale: this.state.scale }
    this.props.onTransform?.(this.handle, { ...next })
    for (const subscriber of this.subscribers) {
      subscriber({ ...next })
    }
  }

  /** The library placing the content itself, as at its named initial position: no prop callback. */
  align(next: StubTransform) {
    this.state = { ...next, previousScale: this.state.scale }
    for (const subscriber of this.subscribers) {
      subscriber({ ...next })
    }
  }

  /** Fires one of the library's gesture callbacks; a stop fires only for a gesture under way. */
  fire(name: Callback, event: Event = new Event(name)) {
    if ((name === 'onPanningStop' && !this.panning) || (name === 'onPinchStop' && !this.pinching)) {
      return
    }
    if (!(event instanceof WheelEvent)) {
      this.track(name)
    }
    const callback = this.props[name] as
      ((ref: ReactZoomPanPinchRef, event: Event) => void) | undefined
    callback?.(this.handle, event)
  }

  private track(name: Callback) {
    if (name === 'onPanningStart') {
      this.cancel()
      this.recalculateBounds()
      this.panning = true
      this.panStart = { ...this.state }
    } else if (name === 'onPanningStop') {
      this.panning = false
      const start = this.panStart
      this.panStart = null
      const moved = start
        ? Math.hypot(this.state.positionX - start.positionX, this.state.positionY - start.positionY)
        : 0
      if (moved > 5) {
        this.drop()
      }
      this.alignToBounds()
    } else if (name === 'onPinchStart') {
      this.pinching = true
      this.panning = false
      this.panStart = null
      this.cancel()
    } else if (name === 'onPinchStop') {
      this.pinching = false
      // Each pinch move calculated the bounds at its scale; the last one stands.
      this.recalculateBounds()
      this.alignToBounds()
    }
  }

  /** An accepted wheel pan: the library aligns 100 ms after the last one (2358–2365). */
  wheelPanned() {
    if (this.wheelAnimationTimer === null) {
      this.recalculateBounds()
    } else {
      clearTimeout(this.wheelAnimationTimer)
    }
    this.wheelAnimationTimer = setTimeout(() => {
      this.wheelAnimationTimer = null
      if (this.mounted) {
        this.alignToBounds()
      }
    }, WHEEL_ALIGN_MS)
  }

  unmount() {
    this.mounted = false
    this.cancel()
    if (this.wheelAnimationTimer !== null) {
      clearTimeout(this.wheelAnimationTimer)
      this.wheelAnimationTimer = null
    }
    if (this.doubleClickTimer !== null) {
      clearTimeout(this.doubleClickTimer)
      this.doubleClickTimer = null
    }
  }

  /** Places the content where the library's `centerOnInit` does, from the stage's size. */
  place() {
    const stage = this.wrapper?.parentElement
    if (!stage || !this.content) {
      return
    }
    const start = startPlacement(
      { width: stage.clientWidth, height: stage.clientHeight },
      this.content,
      this.props.initialPositionY === 'top',
    )
    this.start = { scale: start.scale, positionX: start.x, positionY: start.y }
    this.state = { ...this.start, previousScale: start.scale }
    this.recalculateBounds(start.scale)
  }
}

/** Every library instance mounted, oldest first; a remount adds one. */
export const libraries: LibraryStub[] = []

export function latestLibrary(): LibraryStub {
  const latest = libraries[libraries.length - 1]
  if (!latest) {
    throw new Error('no TransformWrapper has mounted')
  }
  return latest
}

/**
 * For tests on real timers: runs the latest library's animations to their ends and lets the
 * gesture gap, the settle frames and the library's own zoom timers pass.
 */
export async function settleLibrary(ms = 50) {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      libraries[libraries.length - 1]?.finish()
      await new Promise((resolve) => setTimeout(resolve, ms))
    })
  }
}

const StubContext = createContext<LibraryStub | null>(null)

export function TransformWrapper({
  ref,
  children,
  ...props
}: ReactZoomPanPinchProps & { children?: ReactNode }) {
  const [stub] = useState(() => new LibraryStub())
  stub.props = props

  useImperativeHandle(ref, () => stub.handle, [stub])

  useLayoutEffect(() => {
    stub.place()
    libraries.push(stub)

    function handleBlur() {
      stub.panning = false
    }

    addEventListener('blur', handleBlur)
    return () => {
      removeEventListener('blur', handleBlur)
      stub.unmount()
    }
  }, [stub])

  const content =
    typeof children === 'function' ? children(stub.handle as ReactZoomPanPinchContentRef) : children
  return <StubContext.Provider value={stub}>{content}</StubContext.Provider>
}

function bindWrapper(stub: LibraryStub, element: HTMLDivElement) {
  stub.wrapper = element

  function handleWheel(event: WheelEvent) {
    stub.reached.push(event)
    const panning = stub.props.trackPadPanning?.disabled === false && !stub.props.disabled
    if (!panning || event.ctrlKey || stub.panning) {
      return
    }
    if (event.cancelable) {
      event.preventDefault()
    }
    if (event.deltaX !== 0 || event.deltaY !== 0) {
      stub.cancel()
      stub.fire('onPanningStart', event)
      stub.wheelPanned()
    }
  }

  function handleTouchEnd(event: Event) {
    stub.reached.push(event)
    stub.fire('onPanningStop')
    stub.fire('onPinchStop')
  }

  element.addEventListener('wheel', handleWheel, { passive: false })
  element.addEventListener('touchend', handleTouchEnd)
  return () => {
    element.removeEventListener('wheel', handleWheel)
    element.removeEventListener('touchend', handleTouchEnd)
    if (stub.wrapper === element) {
      stub.wrapper = null
    }
  }
}

export function TransformComponent({
  children,
  wrapperStyle,
  contentStyle,
}: {
  children?: ReactNode
  wrapperStyle?: React.CSSProperties
  contentStyle?: React.CSSProperties
}) {
  const stub = useContext(StubContext)
  if (stub) {
    stub.content = {
      width: Number(contentStyle?.width ?? 0),
      height: Number(contentStyle?.height ?? 0),
    }
  }
  const bind = useCallback(
    (element: HTMLDivElement | null) => (element && stub ? bindWrapper(stub, element) : undefined),
    [stub],
  )
  return (
    <div ref={bind} className="react-transform-wrapper" style={wrapperStyle}>
      <div className="react-transform-component" data-library-content style={contentStyle}>
        {children}
      </div>
    </div>
  )
}
