/**
 * `PanZoomStage` against the real `react-zoom-pan-pinch` 4.4.0, not the stub: jsdom gets the
 * stage's and the content's sizes, and fake timers drive the library's frames and its `Date`
 * clock. These tests cover the order of events at the boundary between the controller and the
 * library, where a stand-in can't be trusted to behave as the library does.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PanZoomStage, type PanZoomHandle } from '#/components/ui/PanZoomStage'

const STAGE = { width: 500, height: 400 }
const CONTENT = { width: 500, height: 375 }
const RANGE = { min: 1, max: 3 }
const restorers: (() => void)[] = []

function define(owner: object, name: string, descriptor: PropertyDescriptor) {
  const original = Object.getOwnPropertyDescriptor(owner, name)
  Object.defineProperty(owner, name, { configurable: true, ...descriptor })
  restorers.push(() => {
    if (original) {
      Object.defineProperty(owner, name, original)
    } else {
      Reflect.deleteProperty(owner, name)
    }
  })
}

/**
 * jsdom has no layout: the stage and the library's wrapper are 500 × 400, and the content is the
 * size its style gives it. `offset*` sizes are whole pixels, as a browser reports them.
 */
function boxOf(element: Element, whole = false) {
  if (
    element.hasAttribute('data-pan-zoom-stage') ||
    element.classList.contains('react-transform-wrapper')
  ) {
    return STAGE
  }
  if (element instanceof HTMLElement && element.classList.contains('react-transform-component')) {
    const width = Number.parseFloat(element.style.width)
    const height = Number.parseFloat(element.style.height)
    return whole ? { width: Math.round(width), height: Math.round(height) } : { width, height }
  }
  return { width: 0, height: 0 }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
  })
  for (const [name, side] of [
    ['clientWidth', 'width'],
    ['clientHeight', 'height'],
    ['offsetWidth', 'width'],
    ['offsetHeight', 'height'],
  ] as const) {
    define(HTMLElement.prototype, name, {
      get(this: HTMLElement) {
        return boxOf(this, name.startsWith('offset'))[side]
      },
    })
  }
  define(Element.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      const box = boxOf(this)
      // The content's rectangle follows its transform, as a browser reports it.
      if (this.classList.contains('react-transform-component')) {
        const { x, y, scale } = applied()
        return DOMRect.fromRect({ x, y, width: box.width * scale, height: box.height * scale })
      }
      return DOMRect.fromRect({ x: 0, y: 0, ...box })
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  for (const restore of restorers.splice(0).reverse()) {
    restore()
  }
})

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** The transform the library last applied to the content. */
function applied() {
  const style = (document.querySelector('.react-transform-component') as HTMLElement).style
  const match = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(
    style.transform,
  )
  if (!match) {
    throw new Error(`unreadable transform: ${style.transform}`)
  }
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) }
}

function setup(content: { width: number; height: number } = CONTENT) {
  const handle = createRef<PanZoomHandle>()
  // Each settle against the scale the library had applied when it was published.
  const published: { settled: number; applied: number }[] = []
  const onSettle = vi.fn((settled: number) => {
    published.push({ settled, applied: applied().scale })
  })

  const ui = () => (
    <PanZoomStage
      ref={handle}
      role="group"
      tabIndex={0}
      label="Picture"
      range={RANGE}
      levels={[1, 1.5, 2, 2.5, 3]}
      content={content}
      contentKey="a"
      onZoom={() => undefined}
      onResize={() => undefined}
      onSettle={onSettle}
      data-testid="stage"
    >
      <img alt="picture" src="data:," />
    </PanZoomStage>
  )

  const view = render(ui())
  return { handle, onSettle, published, rerender: () => view.rerender(ui()) }
}

/** A double-click as a browser sends it: two presses and releases, then `dblclick`. */
function doubleClick(point: { x: number; y: number }) {
  const at = { button: 0, clientX: point.x, clientY: point.y }
  for (let click = 0; click < 2; click += 1) {
    fireEvent.mouseDown(picture(), { ...at, buttons: 1 })
    fireEvent.mouseUp(window, at)
  }
  fireEvent.dblClick(picture(), at)
}

function picture() {
  return screen.getByRole('img')
}

function stage() {
  return screen.getByTestId('stage')
}

function wheel(options: {
  deltaX?: number
  deltaY?: number
  ctrlKey?: boolean
  x: number
  y: number
}) {
  // Whether the page may act on it: false when it was prevented.
  return fireEvent.wheel(picture(), {
    deltaX: options.deltaX ?? 0,
    deltaY: options.deltaY ?? 0,
    deltaMode: 0,
    ctrlKey: options.ctrlKey ?? false,
    clientX: options.x,
    clientY: options.y,
  })
}

test('the real library starts at the start placement, steps around the centre and fits', async () => {
  const { handle, onSettle } = setup()
  await wait(50)
  expect(applied()).toEqual({ x: 0, y: 12.5, scale: 1 })
  act(() => handle.current?.step(1))
  await wait(400)
  expect(applied()).toEqual({ x: -125, y: -81.25, scale: 1.5 })
  act(() => handle.current?.fit())
  await wait(600)
  expect(applied()).toEqual({ x: 0, y: 12.5, scale: 1 })
  expect(onSettle.mock.calls).toEqual([[1.5], [1]])
})

test('a double-click zooms to 200% around the point under the pointer', async () => {
  const { onSettle } = setup()
  await wait(50)
  const before = applied()
  const point = { x: (100 - before.x) / before.scale, y: (120 - before.y) / before.scale }
  doubleClick({ x: 100, y: 120 })
  await wait(1000)
  const after = applied()
  expect(after.scale).toBe(2)
  expect(after.x + point.x * after.scale).toBeCloseTo(100, 1)
  expect(after.y + point.y * after.scale).toBeCloseTo(120, 1)
  expect(onSettle).toHaveBeenLastCalledWith(2)
})

test('a double-click back to Fit just after a sideways scroll pan reaches Fit', async () => {
  const { handle, onSettle } = setup()
  await wait(50)
  act(() => handle.current?.step(1))
  await wait(400)
  act(() => handle.current?.step(1))
  await wait(400)
  // Scrolled to the top at 200%.
  for (let i = 0; i < 4; i += 1) {
    wheel({ deltaY: -120, x: 250, y: 200 })
    await wait(16)
  }
  await wait(300)
  expect(applied()).toMatchObject({ scale: 2, y: 0 })
  wheel({ deltaX: 40, x: 250, y: 200 })
  await wait(16)
  doubleClick({ x: 250, y: 200 })
  await wait(1000)
  expect(applied()).toEqual({ x: 0, y: 12.5, scale: 1 })
  expect(onSettle).toHaveBeenLastCalledWith(1)
})

test('a ctrl+scroll just after a scroll pan keeps the point under the pointer', async () => {
  const { handle } = setup()
  await wait(50)
  act(() => handle.current?.step(1))
  await wait(400)
  act(() => handle.current?.step(1))
  await wait(400)
  // Scrolled to the bottom right at 200%.
  for (let i = 0; i < 6; i += 1) {
    wheel({ deltaX: 120, deltaY: 120, x: 500, y: 400 })
    await wait(16)
  }
  await wait(300)
  expect(applied()).toEqual({ x: -500, y: -350, scale: 2 })
  wheel({ deltaY: -40, x: 450, y: 350 })
  await wait(16)
  // The picture point under the pointer before the zoom.
  const before = applied()
  const point = { x: (450 - before.x) / before.scale, y: (350 - before.y) / before.scale }
  wheel({ deltaY: -100, ctrlKey: true, x: 450, y: 350 })
  await wait(1000)
  const after = applied()
  expect(after.scale).toBeGreaterThan(2)
  expect(after.x + point.x * after.scale).toBeCloseTo(450, 1)
  expect(after.y + point.y * after.scale).toBeCloseTo(350, 1)
})

test('a mouse drag along the top edge pans, even when its first move heads into the edge', async () => {
  const { handle, rerender } = setup()
  await wait(50)
  act(() => handle.current?.step(1))
  await wait(400)
  act(() => handle.current?.step(1))
  await wait(400)
  for (let i = 0; i < 4; i += 1) {
    wheel({ deltaY: -120, x: 250, y: 200 })
    await wait(16)
  }
  await wait(300)
  const top = applied()
  expect(top).toMatchObject({ scale: 2, y: 0 })
  fireEvent.mouseDown(picture(), { button: 0, buttons: 1, clientX: 250, clientY: 200 })
  // A render before the first move, such as a sharper image loading, gives the library new props.
  rerender()
  await wait(1)
  // A slight downward start, which the top edge blocks, then sideways.
  fireEvent.mouseMove(window, { buttons: 1, clientX: 250, clientY: 203 })
  fireEvent.mouseMove(window, { buttons: 1, clientX: 190, clientY: 203 })
  await wait(16)
  expect(applied().x).toBeCloseTo(top.x - 60, 5)
  fireEvent.mouseUp(window, { button: 0, clientX: 190, clientY: 203 })
  await wait(600)
})

test('at the bottom of a picture of fractional height, a new wheel goes to the page', async () => {
  const { handle } = setup({ width: 500, height: 333.4 })
  await wait(50)
  for (let step = 0; step < 4; step += 1) {
    act(() => handle.current?.step(1))
    await wait(400)
  }
  expect(applied().scale).toBe(3)
  for (let i = 0; i < 40; i += 1) {
    wheel({ deltaY: 120, x: 250, y: 200 })
    await wait(16)
  }
  await wait(1000)
  const bottom = applied()
  expect(wheel({ deltaY: 120, x: 250, y: 200 })).toBe(true)
  await wait(400)
  expect(applied()).toEqual(bottom)
})

describe('seeded random sequences against the real library', () => {
  test.each(Array.from({ length: 20 }, (_, index) => 20261211 + index))(
    'seed %i settles only what is applied, and nothing of ours moves a drag',
    async (seed) => {
      let state = seed >>> 0

      function nextInt(max: number) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        // The high bits: the low bits of this generator repeat every few calls.
        return Math.floor((state / 2 ** 32) * max)
      }

      const { handle, published } = setup()
      await wait(50)
      const log: string[] = []
      let pressed = false
      let pointer = { x: 250, y: 200 }

      const dragging = () => stage().dataset.pan === 'dragging'

      const steps: (() => Promise<void> | void)[] = [
        () => {
          const deltaY = [-120, -40, -2, 2, 40, 120][nextInt(6)]
          pointer = { x: nextInt(500), y: nextInt(400) }
          log.push(`ctrl-wheel ${deltaY} at ${pointer.x},${pointer.y}`)
          wheel({ deltaY, ctrlKey: true, ...pointer })
        },
        () => {
          const [deltaX, deltaY] = [
            [0, 60],
            [0, -60],
            [60, 0],
            [-60, 0],
          ][nextInt(4)]
          log.push(`wheel ${deltaX},${deltaY}`)
          wheel({ deltaX, deltaY, ...pointer })
        },
        () => {
          if (pressed) {
            return
          }
          pressed = true
          pointer = { x: nextInt(500), y: nextInt(400) }
          log.push(`press at ${pointer.x},${pointer.y}`)
          fireEvent.mouseDown(picture(), { button: 0, buttons: 1, ...clientOf(pointer) })
        },
        () => {
          if (!pressed) {
            return
          }
          pointer = { x: pointer.x + nextInt(81) - 40, y: pointer.y + nextInt(81) - 40 }
          log.push(`move to ${pointer.x},${pointer.y}`)
          fireEvent.mouseMove(window, { buttons: 1, ...clientOf(pointer) })
        },
        () => {
          if (!pressed) {
            return
          }
          pressed = false
          log.push('release')
          fireEvent.mouseUp(window, { button: 0, ...clientOf(pointer) })
        },
        () => {
          // A double-click is two whole clicks, so never while the button is held.
          if (pressed) {
            return
          }
          pointer = { x: nextInt(500), y: nextInt(400) }
          log.push(`double-click at ${pointer.x},${pointer.y}`)
          doubleClick(pointer)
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
          const key = ['ArrowLeft', 'ArrowDown', '+', '-', '0'][nextInt(5)]
          log.push(`key ${key}`)
          fireEvent.keyDown(stage(), { key })
        },
        () => {
          log.push('window blur')
          pressed = false
          act(() => {
            window.dispatchEvent(new Event('blur'))
          })
        },
        async () => {
          const ms = [8, 16, 50, 120, 250][nextInt(5)]
          log.push(`wait ${ms}`)
          await wait(ms)
        },
      ]

      try {
        for (let index = 0; index < 150; index += 1) {
          const before = applied()
          const wasDragging = dragging()
          await steps[nextInt(steps.length)]()
          const after = applied()
          expect(after.scale).toBeGreaterThanOrEqual(RANGE.min - 1e-9)
          expect(after.scale).toBeLessThanOrEqual(RANGE.max + 1e-9)
          // Nothing of ours zooms a picture the library is dragging (D2).
          if (wasDragging && dragging()) {
            expect(after.scale).toBe(before.scale)
          }
          for (const { settled, applied: scale } of published) {
            expect(settled).toBeCloseTo(scale, 6)
          }
        }
        if (pressed) {
          fireEvent.mouseUp(window, { button: 0, ...clientOf(pointer) })
          log.push('release')
        }
        log.push('quiet')
        await wait(1000)
        await wait(1000)
        // Once everything has ended, the last settle is the picture's zoom.
        expect(published.at(-1)?.settled ?? 1).toBeCloseTo(applied().scale, 6)
        expect(dragging()).toBe(false)
      } catch (error) {
        throw new Error(`seed ${seed} failed after [${log.join(', ')}]: ${String(error)}`, {
          cause: error,
        })
      }
    },
  )
})

function clientOf(point: { x: number; y: number }) {
  return { clientX: point.x, clientY: point.y }
}
