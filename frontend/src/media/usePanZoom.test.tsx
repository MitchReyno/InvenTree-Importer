import { act, render, screen } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { usePanZoom, type ScrollerRef } from './usePanZoom'
import { settle, wheelZoom } from './zoom'

const RANGE = { min: 1, max: 3 }
const STAGE = { width: 500, height: 400 }
/** A landscape picture's size at zoom 1, letterboxed in the stage. */
const PICTURE = { width: 400, height: 300 }
const CLASSIC_SCROLLBAR = 15

/*
 * jsdom has no layout. These getters lay out any element marked `data-fake-scroller` as a stage
 * that scrolls its first child, centred while smaller (as the previews' auto margins do), with the
 * stage at the page's top left.
 */
const scrollPositions = new WeakMap<Element, { left: number; top: number }>()
const restorers: (() => void)[] = []

function isScroller(element: Element) {
  return element instanceof HTMLElement && element.dataset.fakeScroller !== undefined
}

function contentSize(scroller: HTMLElement) {
  const content = scroller.firstElementChild as HTMLElement | null
  return {
    width: Number(content?.dataset.width ?? 0),
    height: Number(content?.dataset.height ?? 0),
  }
}

function scrollbar(scroller: HTMLElement) {
  return scroller.dataset.overlay === undefined ? CLASSIC_SCROLLBAR : 0
}

function maxScroll(scroller: HTMLElement) {
  const size = contentSize(scroller)
  return {
    left: Math.max(0, size.width - STAGE.width),
    top: Math.max(0, size.height - STAGE.height),
  }
}

function position(scroller: HTMLElement) {
  // A browser clamps a scroll position for good when its content shrinks.
  const stored = scrollPositions.get(scroller) ?? { left: 0, top: 0 }
  const max = maxScroll(scroller)
  const clamped = { left: Math.min(stored.left, max.left), top: Math.min(stored.top, max.top) }
  scrollPositions.set(scroller, clamped)
  return clamped
}

function stub<K extends keyof HTMLElement>(
  name: K,
  descriptor: (original: PropertyDescriptor | undefined) => PropertyDescriptor,
) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  const owner = original ? HTMLElement.prototype : Element.prototype
  const inherited = original ?? Object.getOwnPropertyDescriptor(Element.prototype, name)
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    ...descriptor(inherited),
  })
  restorers.push(() => {
    if (original) {
      Object.defineProperty(owner, name, original)
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, name)
    }
  })
}

function installLayout() {
  stub('clientWidth', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this) ? STAGE.width : (original?.get?.call(this) as number)
    },
  }))
  stub('clientHeight', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this) ? STAGE.height : (original?.get?.call(this) as number)
    },
  }))
  stub('offsetWidth', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this)
        ? STAGE.width + scrollbar(this)
        : (original?.get?.call(this) as number)
    },
  }))
  stub('offsetHeight', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this)
        ? STAGE.height + scrollbar(this)
        : (original?.get?.call(this) as number)
    },
  }))
  stub('scrollWidth', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this)
        ? Math.max(STAGE.width, contentSize(this).width)
        : (original?.get?.call(this) as number)
    },
  }))
  stub('scrollHeight', (original) => ({
    get(this: HTMLElement) {
      return isScroller(this)
        ? Math.max(STAGE.height, contentSize(this).height)
        : (original?.get?.call(this) as number)
    },
  }))
  stub('scrollLeft', () => ({
    get(this: HTMLElement) {
      return isScroller(this) ? position(this).left : 0
    },
    set(this: HTMLElement, value: number) {
      const max = maxScroll(this)
      const current = position(this)
      scrollPositions.set(this, { ...current, left: Math.min(max.left, Math.max(0, value)) })
    },
  }))
  stub('scrollTop', () => ({
    get(this: HTMLElement) {
      return isScroller(this) ? position(this).top : 0
    },
    set(this: HTMLElement, value: number) {
      const max = maxScroll(this)
      const current = position(this)
      scrollPositions.set(this, { ...current, top: Math.min(max.top, Math.max(0, value)) })
    },
  }))
  stub('getBoundingClientRect', (original) => ({
    value(this: HTMLElement) {
      if (isScroller(this)) {
        return rect(0, 0, STAGE.width + scrollbar(this), STAGE.height + scrollbar(this))
      }
      const parent = this.parentElement
      if (parent && isScroller(parent) && parent.firstElementChild === this) {
        const size = contentSize(parent)
        const scroll = position(parent)
        const left = Math.max(0, (STAGE.width - size.width) / 2) - scroll.left
        const top = Math.max(0, (STAGE.height - size.height) / 2) - scroll.top
        return rect(left, top, size.width, size.height)
      }
      return (original?.value as () => DOMRect).call(this)
    },
  }))
  const captured = new WeakMap<Element, number>()
  stub('setPointerCapture', () => ({
    value(this: HTMLElement, pointerId: number) {
      captured.set(this, pointerId)
    },
  }))
  stub('releasePointerCapture', () => ({
    value(this: HTMLElement) {
      captured.delete(this)
    },
  }))
  stub('hasPointerCapture', () => ({
    value(this: HTMLElement, pointerId: number) {
      return captured.get(this) === pointerId
    },
  }))
}

function rect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

/** Wheel and pointer events carry the times the test gives them, so gestures are deterministic. */
let clock = 0

function at<T extends Event>(event: T, time: number): T {
  Object.defineProperty(event, 'timeStamp', { value: time })
  return event
}

function later(ms: number) {
  clock += ms
  return clock
}

interface WheelInit {
  deltaY?: number
  deltaX?: number
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  deltaMode?: number
  x?: number
  y?: number
  cancelable?: boolean
  gap?: number
}

function wheel(target: EventTarget, init: WheelInit = {}) {
  const event = at(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: init.cancelable ?? true,
      deltaY: init.deltaY ?? 0,
      deltaX: init.deltaX ?? 0,
      deltaMode: init.deltaMode ?? 0,
      ctrlKey: init.ctrlKey ?? false,
      shiftKey: init.shiftKey ?? false,
      altKey: init.altKey ?? false,
      clientX: init.x ?? 250,
      clientY: init.y ?? 200,
    }),
    later(init.gap ?? 16),
  )
  target.dispatchEvent(event)
  return event
}

function pointer(
  type: string,
  target: EventTarget,
  x: number,
  y: number,
  init: { pointerType?: string; button?: number; pointerId?: number; buttons?: number } = {},
) {
  // A browser reports the primary button held on presses and moves, and released on a release.
  const held = type === 'pointerup' || type === 'pointercancel' ? 0 : 1
  const event = at(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: init.button ?? 0,
      buttons: init.buttons ?? held,
      pointerType: init.pointerType ?? 'mouse',
      pointerId: init.pointerId ?? 1,
    }),
    later(16),
  )
  target.dispatchEvent(event)
  return event
}

function click(target: EventTarget) {
  return target.dispatchEvent(
    at(new MouseEvent('click', { bubbles: true, cancelable: true }), later(1)),
  )
}

interface HarnessProps {
  initial?: number
  disabled?: boolean
  overlay?: boolean
  contentKey?: string
  generation?: number
  alsoRef?: ScrollerRef
  picture?: { width: number; height: number }
  onPictureClick?: () => void
  expose?: (controls: { setZoom: (zoom: number) => void }) => void
}

const onZoom = vi.fn<(zoom: number) => void>()

function Harness({
  initial = 1,
  disabled = false,
  overlay = false,
  contentKey,
  generation = 0,
  alsoRef,
  picture = PICTURE,
  onPictureClick,
  expose,
}: HarnessProps) {
  const [zoom, setZoom] = useState(initial)
  const handleZoom = useCallback((next: number) => {
    onZoom(next)
    setZoom(next)
  }, [])
  expose?.({ setZoom })
  const ref = usePanZoom({ zoom, onZoom: handleZoom, range: RANGE, disabled, contentKey, alsoRef })
  return (
    <div
      key={generation}
      ref={ref}
      data-testid="scroller"
      data-fake-scroller=""
      data-overlay={overlay ? '' : undefined}
      data-zoom={zoom}
    >
      <div
        data-testid="picture"
        data-width={picture.width * zoom}
        data-height={picture.height * zoom}
        onClick={onPictureClick}
      />
    </div>
  )
}

function scroller() {
  return screen.getByTestId('scroller')
}

function picture() {
  return screen.getByTestId('picture')
}

function shownZoom() {
  return Number(scroller().dataset.zoom)
}

beforeEach(() => {
  installLayout()
  clock = later(10_000)
  onZoom.mockClear()
})

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.()
  }
})

describe('wheel', () => {
  test('a forward wheel over the picture at Fit zooms in and is prevented', () => {
    render(<Harness />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(picture(), { deltaY: -100 })
    })
    expect(event?.defaultPrevented).toBe(true)
    expect(shownZoom()).toBeCloseTo(1.2, 5)
  })

  test('a backward wheel at Fit scrolls the page', () => {
    render(<Harness />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(picture(), { deltaY: 100 })
    })
    expect(event?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBe(1)
  })

  test('a pinch at Fit is prevented in both directions, so the page never zooms', () => {
    render(<Harness />)
    let outward: WheelEvent | undefined
    let inward: WheelEvent | undefined
    act(() => {
      outward = wheel(picture(), { deltaY: -10, ctrlKey: true })
    })
    act(() => {
      inward = wheel(picture(), { deltaY: 500, ctrlKey: true })
    })
    expect(outward?.defaultPrevented).toBe(true)
    expect(inward?.defaultPrevented).toBe(true)
    expect(shownZoom()).toBe(1)
  })

  test('a tall document at Fit scrolls inside the stage first, then zooms at its top', () => {
    render(<Harness picture={{ width: 300, height: 900 }} />)
    let down: WheelEvent | undefined
    act(() => {
      down = wheel(picture(), { deltaY: 100 })
    })
    expect(down?.defaultPrevented).toBe(false)
    scroller().scrollTop = 120
    let upWithRoom: WheelEvent | undefined
    act(() => {
      upWithRoom = wheel(picture(), { deltaY: -100, gap: 500 })
    })
    expect(upWithRoom?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBe(1)
    scroller().scrollTop = 0
    act(() => {
      wheel(picture(), { deltaY: -100, gap: 500 })
    })
    expect(shownZoom()).toBeGreaterThan(1)
  })

  test('zooming out continues past Fit without scrolling the page until a new gesture', () => {
    render(<Harness initial={2} />)
    const events: WheelEvent[] = []
    act(() => {
      for (let notch = 0; notch < 8; notch += 1) {
        events.push(wheel(picture(), { deltaY: 100 }))
      }
    })
    expect(shownZoom()).toBe(1)
    expect(events.every((event) => event.defaultPrevented)).toBe(true)
    let next: WheelEvent | undefined
    act(() => {
      next = wheel(picture(), { deltaY: 100, gap: 300 })
    })
    expect(next?.defaultPrevented).toBe(false)
  })

  test('a gesture started elsewhere keeps scrolling when the preview comes under the pointer', () => {
    render(<Harness />)
    let over: WheelEvent | undefined
    act(() => {
      wheel(document.body, { deltaY: -100 })
      over = wheel(picture(), { deltaY: -100 })
    })
    expect(over?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBe(1)
  })

  test('a pinch straight after a page scroll is a new gesture and zooms', () => {
    render(<Harness />)
    let pinch: WheelEvent | undefined
    act(() => {
      wheel(document.body, { deltaY: -100 })
      pinch = wheel(picture(), { deltaY: -20, ctrlKey: true })
    })
    expect(pinch?.defaultPrevented).toBe(true)
    expect(shownZoom()).toBeGreaterThan(1)
  })

  test('a first event the browser made non-cancelable counts as started elsewhere', () => {
    render(<Harness initial={2} />)
    act(() => {
      wheel(picture(), { deltaY: -100, cancelable: false })
      wheel(picture(), { deltaY: -100 })
    })
    expect(shownZoom()).toBe(2)
  })

  test('an owned gesture keeps zooming, once each event, after the pointer leaves the stage', () => {
    render(<Harness initial={1.5} />)
    let outside: WheelEvent | undefined
    act(() => {
      wheel(picture(), { deltaY: -100 })
    })
    onZoom.mockClear()
    act(() => {
      outside = wheel(document.body, { deltaY: -100 })
    })
    expect(outside?.defaultPrevented).toBe(true)
    expect(onZoom).toHaveBeenCalledTimes(1)
    expect(shownZoom()).toBeCloseTo(wheelZoom(wheelZoom(1.5, -100, RANGE), -100, RANGE), 5)
  })

  test('each event is applied once when both the stage and the window see it', () => {
    render(<Harness initial={1.5} />)
    act(() => {
      wheel(picture(), { deltaY: -100 })
      wheel(picture(), { deltaY: -100 })
    })
    expect(onZoom).toHaveBeenCalledTimes(2)
    expect(shownZoom()).toBeCloseTo(wheelZoom(wheelZoom(1.5, -100, RANGE), -100, RANGE), 5)
  })

  test('a sideways swipe over a zoomed picture scrolls natively', () => {
    render(<Harness initial={2} />)
    let swipe: WheelEvent | undefined
    let shifted: WheelEvent | undefined
    act(() => {
      swipe = wheel(picture(), { deltaX: 60, deltaY: 5 })
    })
    act(() => {
      shifted = wheel(picture(), { deltaY: 100, shiftKey: true, gap: 500 })
    })
    expect(swipe?.defaultPrevented).toBe(false)
    expect(shifted?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBe(2)
  })

  test('alt or meta leaves the wheel to the browser', () => {
    render(<Harness initial={2} />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(picture(), { deltaY: -100, altKey: true, ctrlKey: true })
    })
    expect(event?.defaultPrevented).toBe(false)
  })

  test('a still wheel event neither starts nor extends a gesture', () => {
    render(<Harness />)
    let forward: WheelEvent | undefined
    act(() => {
      wheel(document.body, { deltaY: 100 })
      wheel(picture(), { gap: 300 })
      forward = wheel(picture(), { deltaY: -100 })
    })
    expect(forward?.defaultPrevented).toBe(true)
    expect(shownZoom()).toBeGreaterThan(1)
  })

  test('the window stops listening once an owned gesture ends', () => {
    vi.useFakeTimers()
    try {
      const added = vi.spyOn(window, 'addEventListener')
      const removed = vi.spyOn(window, 'removeEventListener')
      render(<Harness initial={2} />)
      act(() => {
        wheel(picture(), { deltaY: -100 })
      })
      const owner = added.mock.calls.find(
        ([type, , options]) =>
          type === 'wheel' && typeof options === 'object' && options.passive === false,
      )?.[1]
      expect(owner).toBeDefined()
      act(() => {
        vi.advanceTimersByTime(250)
      })
      expect(
        removed.mock.calls.some(([type, listener]) => type === 'wheel' && listener === owner),
      ).toBe(true)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  test('a wheel-in at the ceiling is consumed and changes nothing', () => {
    render(<Harness initial={3} />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(picture(), { deltaY: -100 })
    })
    expect(event?.defaultPrevented).toBe(true)
    expect(onZoom).not.toHaveBeenCalled()
  })

  test('a disabled preview leaves the wheel alone', () => {
    render(<Harness disabled />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(picture(), { deltaY: -100 })
    })
    expect(event?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBe(1)
  })

  test('a wheel over a classic scrollbar is not over the stage', () => {
    render(<Harness initial={2} />)
    let event: WheelEvent | undefined
    act(() => {
      event = wheel(scroller(), { deltaY: -100, x: STAGE.width + 5 })
    })
    expect(event?.defaultPrevented).toBe(false)
  })

  test('a still wheel event after an owned gesture ends is left to the page', () => {
    const added = vi.spyOn(window, 'addEventListener')
    try {
      render(<Harness initial={2} />)
      act(() => {
        wheel(picture(), { deltaY: -100 })
      })
      added.mockClear()
      let still: WheelEvent | undefined
      let elsewhere: WheelEvent | undefined
      act(() => {
        still = wheel(picture(), { gap: 1000 })
        elsewhere = wheel(document.body, { gap: 50 })
      })
      expect(still?.defaultPrevented).toBe(false)
      expect(elsewhere?.defaultPrevented).toBe(false)
      expect(added.mock.calls.some(([type]) => type === 'wheel')).toBe(false)
    } finally {
      vi.restoreAllMocks()
    }
  })

  test('a Safari pinch stops zooming once the preview is disabled', () => {
    const { rerender } = render(<Harness initial={1.5} />)

    function gesture(type: string, scale: number) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { scale, clientX: 250, clientY: 200 })
      picture().dispatchEvent(event)
      return event
    }

    act(() => {
      gesture('gesturestart', 1)
    })
    rerender(<Harness initial={1.5} disabled />)
    let change: Event | undefined
    act(() => {
      change = gesture('gesturechange', 1.5)
    })
    expect(change?.defaultPrevented).toBe(false)
    expect(shownZoom()).toBeCloseTo(1.5, 5)
  })

  test('Safari pinch gestures zoom by scale, and their ctrl-wheel twins do not zoom again', () => {
    render(<Harness />)

    function gesture(type: string, scale: number) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { scale, clientX: 250, clientY: 200 })
      picture().dispatchEvent(event)
      return event
    }

    let start: Event | undefined
    act(() => {
      start = gesture('gesturestart', 1)
      gesture('gesturechange', 1.5)
      wheel(picture(), { deltaY: -40, ctrlKey: true })
    })
    expect(start?.defaultPrevented).toBe(true)
    expect(shownZoom()).toBeCloseTo(1.5, 5)
    act(() => {
      gesture('gestureend', 1.5)
    })
  })
})

describe('anchoring', () => {
  test('a zoom keeps the point under the pointer once the picture overflows', () => {
    render(<Harness initial={1.5} />)
    // The 600 × 450 picture overflows a 500 × 400 stage; point at three quarters across it.
    act(() => {
      wheel(picture(), { deltaY: -100, x: 450, y: 200 })
    })
    const width = PICTURE.width * shownZoom()
    expect(scroller().scrollLeft).toBeCloseTo(0.75 * width - 450, 5)
  })

  test('a picture still smaller than the stage stays centred', () => {
    render(<Harness />)
    act(() => {
      wheel(picture(), { deltaY: -50, x: 400, y: 300 })
    })
    expect(shownZoom()).toBeGreaterThan(1)
    expect(scroller().scrollLeft).toBe(0)
    expect(scroller().scrollTop).toBe(0)
  })

  test('a zoom set before the anchor applies discards it', () => {
    let controls: { setZoom: (zoom: number) => void } | undefined
    render(<Harness initial={1.5} expose={(value) => (controls = value)} />)
    scroller().scrollLeft = 40
    act(() => {
      wheel(picture(), { deltaY: -100, x: 450 })
      controls?.setZoom(2)
    })
    expect(shownZoom()).toBe(2)
    expect(scroller().scrollLeft).toBe(40)
  })

  test('new content at the same zoom discards the anchor', () => {
    const { rerender } = render(<Harness initial={1.5} contentKey="a" />)
    scroller().scrollLeft = 40
    act(() => {
      wheel(picture(), { deltaY: -100, x: 450 })
      rerender(<Harness initial={1.5} contentKey="b" />)
    })
    expect(scroller().scrollLeft).toBe(40)
  })
})

describe('drag', () => {
  test('a mouse drag past the threshold pans the picture and captures the pointer', () => {
    render(<Harness initial={2} />)
    scroller().scrollLeft = 100
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 298, 200)
    })
    expect(scroller().dataset.pan).not.toBe('dragging')
    act(() => {
      pointer('pointermove', picture(), 250, 190)
    })
    expect(scroller().dataset.pan).toBe('dragging')
    expect(scroller().hasPointerCapture(1)).toBe(true)
    expect(scroller().scrollLeft).toBe(150)
    expect(scroller().scrollTop).toBe(10)
    act(() => {
      pointer('pointerup', picture(), 250, 190)
    })
    expect(scroller().dataset.pan).toBe('ready')
    expect(scroller().hasPointerCapture(1)).toBe(false)
  })

  test('the click after a moved drag is suppressed, and a still press is an ordinary click', () => {
    const onPictureClick = vi.fn()
    render(<Harness initial={2} onPictureClick={onPictureClick} />)
    let down: PointerEvent | undefined
    act(() => {
      down = pointer('pointerdown', picture(), 300, 200)
      pointer('pointerup', picture(), 300, 200)
      click(picture())
    })
    expect(down?.defaultPrevented).toBe(false)
    expect(onPictureClick).toHaveBeenCalledTimes(1)
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 200, 200)
      pointer('pointerup', picture(), 200, 200)
      click(picture())
    })
    expect(onPictureClick).toHaveBeenCalledTimes(1)
    act(() => {
      click(picture())
    })
    expect(onPictureClick).toHaveBeenCalledTimes(2)
  })

  test('a press that cannot pan drops an earlier pending drag', () => {
    const onPictureClick = vi.fn()
    let controls: { setZoom: (zoom: number) => void } | undefined
    render(
      <Harness
        initial={2}
        onPictureClick={onPictureClick}
        expose={(value) => (controls = value)}
      />,
    )
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      controls?.setZoom(1)
    })
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 200, 200)
      pointer('pointerup', picture(), 200, 200)
      click(picture())
    })
    expect(scroller().dataset.pan).toBeUndefined()
    expect(onPictureClick).toHaveBeenCalledTimes(1)
  })

  test('the hand follows a zoom before the pointer moves', () => {
    let controls: { setZoom: (zoom: number) => void } | undefined
    render(<Harness expose={(value) => (controls = value)} />)
    expect(scroller().dataset.pan).toBeUndefined()
    act(() => {
      controls?.setZoom(2)
    })
    expect(scroller().dataset.pan).toBe('ready')
    act(() => {
      controls?.setZoom(1)
    })
    expect(scroller().dataset.pan).toBeUndefined()
  })

  test('a move with no button held ends the drag instead of panning', () => {
    render(<Harness initial={2} />)
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      // A context menu swallowed the release.
      pointer('pointermove', picture(), 200, 200, { buttons: 0 })
      pointer('pointermove', picture(), 100, 200)
    })
    expect(scroller().scrollLeft).toBe(0)
    expect(scroller().dataset.pan).toBe('ready')
  })

  test('a context menu or leaving the window ends a pending drag', () => {
    render(<Harness initial={2} />)
    for (const end of [
      () => picture().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })),
      () => window.dispatchEvent(new Event('blur')),
    ]) {
      act(() => {
        pointer('pointerdown', picture(), 300, 200)
        end()
        pointer('pointermove', picture(), 200, 200)
      })
      expect(scroller().scrollLeft).toBe(0)
    }
  })

  test('a replaced scroller shows its hand before the pointer moves', () => {
    const { rerender } = render(<Harness initial={2} generation={0} />)
    rerender(<Harness initial={2} generation={1} />)
    expect(scroller().dataset.pan).toBe('ready')
  })

  test('no selection starts while a drag is pending', () => {
    render(<Harness initial={2} />)
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
    })
    const selection = new Event('selectstart', { bubbles: true, cancelable: true })
    picture().dispatchEvent(selection)
    expect(selection.defaultPrevented).toBe(true)
  })

  test('touch, pen, other buttons and a picture that fits do not pan', () => {
    const { unmount } = render(<Harness initial={2} />)
    scroller().scrollLeft = 100
    for (const init of [{ pointerType: 'touch' }, { pointerType: 'pen' }, { button: 2 }]) {
      act(() => {
        pointer('pointerdown', picture(), 300, 200, init)
        pointer('pointermove', picture(), 200, 200, init)
        pointer('pointerup', picture(), 200, 200, init)
      })
    }
    expect(scroller().scrollLeft).toBe(100)
    unmount()
    render(<Harness />)
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 200, 200)
    })
    expect(scroller().dataset.pan).toBeUndefined()
  })

  test('presses on a classic or an overlay scrollbar do not pan', () => {
    const { unmount } = render(<Harness initial={2} />)
    act(() => {
      pointer('pointerdown', scroller(), STAGE.width + 5, 200)
      pointer('pointermove', scroller(), STAGE.width + 5, 100)
    })
    expect(scroller().dataset.pan).not.toBe('dragging')
    unmount()
    render(<Harness initial={2} overlay />)
    act(() => {
      pointer('pointerdown', scroller(), STAGE.width - 6, 200)
      pointer('pointermove', scroller(), STAGE.width - 6, 100)
    })
    expect(scroller().dataset.pan).not.toBe('dragging')
    act(() => {
      pointer('pointerup', scroller(), STAGE.width - 6, 100)
      pointer('pointerdown', scroller(), 200, STAGE.height - 6)
      pointer('pointermove', scroller(), 100, STAGE.height - 6)
    })
    expect(scroller().dataset.pan).not.toBe('dragging')
  })

  test('a replaced scroller ends the drag and the new one pans and zooms', () => {
    const { rerender } = render(<Harness initial={2} generation={0} />)
    const old = scroller()
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 200, 200)
    })
    rerender(<Harness initial={2} generation={1} />)
    expect(scroller()).not.toBe(old)
    act(() => {
      pointer('pointermove', document.body, 100, 200)
    })
    expect(scroller().scrollLeft).toBe(0)
    act(() => {
      pointer('pointerdown', picture(), 300, 200)
      pointer('pointermove', picture(), 200, 200)
    })
    expect(scroller().scrollLeft).toBe(100)
    act(() => {
      pointer('pointerup', picture(), 200, 200)
      wheel(picture(), { deltaY: -100, gap: 500 })
    })
    expect(shownZoom()).toBeGreaterThan(2)
  })
})

test('a composed ref without a cleanup is called with null when the scroller goes', () => {
  const alsoRef = vi.fn<ScrollerRef>()
  const { unmount } = render(<Harness alsoRef={alsoRef} />)
  const element = scroller()
  unmount()
  expect(alsoRef.mock.calls).toEqual([[element], [null]])
})

test('a composed ref runs and cleans up with the hook', () => {
  const cleanup = vi.fn()
  const alsoRef = vi.fn<ScrollerRef>(() => cleanup)
  const { unmount } = render(<Harness alsoRef={alsoRef} />)
  expect(alsoRef).toHaveBeenCalledWith(scroller())
  unmount()
  expect(cleanup).toHaveBeenCalledTimes(1)
})

test('seeded random sequence keeps zoom, drag, anchor and click invariants', () => {
  const seed = 20261211
  let state = seed >>> 0

  function nextInt(max: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % max
  }

  let controls: { setZoom: (zoom: number) => void } | undefined
  let generation = 0
  let contentKey = 'page-1'
  const onPictureClick = vi.fn()

  function harness() {
    return (
      <Harness
        initial={1}
        generation={generation}
        contentKey={contentKey}
        onPictureClick={onPictureClick}
        expose={(value) => (controls = value)}
      />
    )
  }

  const { rerender } = render(harness())
  const log: string[] = []
  let moved = false
  let pressed = false

  const steps: (() => void)[] = [
    () => {
      const deltaY = nextInt(2) === 0 ? -100 : 100
      log.push(`wheel ${deltaY}`)
      act(() => {
        wheel(picture(), { deltaY, gap: nextInt(2) === 0 ? 16 : 400 })
      })
    },
    () => {
      const deltaY = nextInt(2) === 0 ? -30 : 30
      log.push(`pinch ${deltaY}`)
      act(() => {
        wheel(picture(), { deltaY, ctrlKey: true })
      })
    },
    () => {
      log.push('two wheels before a render')
      act(() => {
        wheel(picture(), { deltaY: -100, x: 100 + nextInt(300) })
        wheel(picture(), { deltaY: -100, x: 100 + nextInt(300) })
      })
    },
    () => {
      log.push('wheel outside')
      act(() => {
        wheel(document.body, { deltaY: 100 })
      })
    },
    () => {
      log.push('page flick then pinch')
      act(() => {
        wheel(document.body, { deltaY: -100 })
        wheel(picture(), { deltaY: -20, ctrlKey: true })
      })
    },
    () => {
      log.push('non-cancelable wheel')
      act(() => {
        wheel(picture(), { deltaY: -100, cancelable: false, gap: 400 })
      })
    },
    () => {
      log.push('pointer down')
      act(() => {
        pointer('pointerdown', picture(), 250, 200)
      })
      const zoom = shownZoom()
      pressed = PICTURE.width * zoom > STAGE.width || PICTURE.height * zoom > STAGE.height
      moved = false
    },
    () => {
      const distance = nextInt(2) === 0 ? 2 : 60
      log.push(`pointer move ${distance}`)
      act(() => {
        pointer('pointermove', picture(), 250 - distance, 200)
      })
      if (pressed && distance > 4) {
        moved = true
      }
    },
    () => {
      log.push('pointer up and click')
      const suppressed = pressed && moved
      const before = onPictureClick.mock.calls.length
      act(() => {
        pointer('pointerup', picture(), 200, 200)
        click(picture())
      })
      expect(onPictureClick.mock.calls.length - before).toBe(suppressed ? 0 : 1)
      expect(scroller().dataset.pan).not.toBe('dragging')
      pressed = false
      moved = false
    },
    () => {
      log.push('pointer cancel')
      act(() => {
        pointer('pointercancel', picture(), 200, 200)
      })
      expect(scroller().dataset.pan).not.toBe('dragging')
      pressed = false
      moved = false
    },
    () => {
      const zoom = [1, 1.5, 2, 2.5, 3][nextInt(5)]
      log.push(`button ${zoom} after a wheel`)
      const before = scroller().scrollLeft
      const wheelTarget = wheelZoom(shownZoom(), -100, RANGE)
      act(() => {
        wheel(picture(), { deltaY: -100, x: nextInt(500) })
        controls?.setZoom(zoom)
      })
      // Only a different zoom discards the anchor; the zoom the wheel asked for keeps it.
      if (zoom !== wheelTarget) {
        const max = Math.max(0, PICTURE.width * zoom - STAGE.width)
        expect(scroller().scrollLeft).toBe(Math.min(before, max))
      }
    },
    () => {
      const gap = [16, 100, 300, 1000][nextInt(4)]
      log.push(`still wheel after ${gap} ms`)
      const zoom = shownZoom()
      let still: WheelEvent | undefined
      act(() => {
        still = wheel(nextInt(2) === 0 ? picture() : document.body, { gap })
      })
      expect(shownZoom()).toBe(zoom)
      // Past the gap no gesture is held, so nothing claims a still event.
      if (gap >= 200) {
        expect(still?.defaultPrevented).toBe(false)
      }
    },
    () => {
      log.push('page change at Fit')
      act(() => {
        contentKey = `page-${nextInt(1000)}`
        controls?.setZoom(1)
        rerender(harness())
      })
    },
    () => {
      log.push('scroller replaced')
      generation += 1
      act(() => {
        rerender(harness())
      })
      expect(scroller().dataset.pan).not.toBe('dragging')
      pressed = false
      moved = false
    },
  ]

  try {
    for (let step = 0; step < 400; step += 1) {
      steps[nextInt(steps.length)]()
      const zoom = shownZoom()
      expect(zoom).toBeGreaterThanOrEqual(RANGE.min)
      expect(zoom).toBeLessThanOrEqual(RANGE.max)
      expect(settle(zoom, RANGE)).toBe(zoom)
      if (!pressed) {
        expect(scroller().dataset.pan).not.toBe('dragging')
      }
    }
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${log.join(', ')}]: ${String(error)}`, {
      cause: error,
    })
  }
})
