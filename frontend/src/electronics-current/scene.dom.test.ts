import { BufferGeometry, Vector3, type Fog, type Mesh, type Scene } from 'three'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { FINISHES } from './finishes'
import type { PartType } from './part-model'
import { WICK_ANCHOR } from './parts/wick'
import { createElectronicsCurrent, HANGING_LAYER_NAME } from './scene'

interface FakeRenderer {
  lastScene: Scene | null
  renders: number
  disposed: boolean
  pixelRatio: number
}

const rendering = vi.hoisted(() => ({ instances: [] as FakeRenderer[] }))

// Lets one test fill the masthead with a single part type; null keeps the real weighted pick.
const catalogue = vi.hoisted(() => ({ forcedType: null as PartType | null }))

vi.mock('./catalogue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./catalogue')>()

  return {
    ...actual,
    pickPartType: (random: () => number) => catalogue.forcedType ?? actual.pickPartType(random),
  }
})

// jsdom has no WebGL: replace only the renderer and keep the rest of three.js real.
vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()

  class TestRenderer {
    lastScene: Scene | null = null
    renders = 0
    disposed = false
    pixelRatio = 1

    constructor() {
      rendering.instances.push(this)
    }

    setPixelRatio(ratio: number): void {
      this.pixelRatio = ratio
    }

    setClearColor(): void {}

    setSize(): void {}

    render(scene: Scene): void {
      this.lastScene = scene
      this.renders += 1
    }

    dispose(): void {
      this.disposed = true
    }
  }

  return { ...actual, WebGLRenderer: TestRenderer }
})

let frames: FrameRequestCallback[] = []
let visibilityCallback: IntersectionObserverCallback | null = null
let resizeCallback: (() => void) | null = null
const observers = { resizeDisconnect: vi.fn(), visibilityDisconnect: vi.fn() }

/** Deterministic random source so every run lays out the same parts. */
function seededRandom(seed: number): () => number {
  let state = seed

  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296

    return state / 4294967296
  }
}

// Frame timestamps keep advancing across calls, so stepping one frame at a time is still 16.7 ms.
let clock = 0

function runFrames(count: number): void {
  clock = Math.max(clock, performance.now())

  for (let index = 0; index < count; index++) {
    const next = frames.shift()

    if (!next) {
      return
    }

    clock += 16.7
    next(clock)
  }
}

function setVisible(visible: boolean): void {
  visibilityCallback?.(
    [{ isIntersecting: visible } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  )
}

/** The scene's part objects, leaving out the layer that holds loose ends. */
function partObjects(scene: Scene | null | undefined) {
  return (scene?.children ?? []).filter((child) => child.name !== HANGING_LAYER_NAME)
}

function currentRenderer(): FakeRenderer {
  return rendering.instances[rendering.instances.length - 1]
}

function start(reducedMotion: boolean) {
  const controller = createElectronicsCurrent(document.createElement('canvas'), {
    reducedMotion,
    random: seededRandom(7),
  })

  if (!controller) {
    throw new Error('expected a controller with the fake renderer')
  }

  return controller
}

beforeEach(() => {
  frames = []
  visibilityCallback = null
  resizeCallback = null
  rendering.instances.length = 0
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      frames.push(callback)

      return frames.length
    }),
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallback = callback
      }

      observe(): void {}

      disconnect(): void {
        observers.resizeDisconnect()
      }
    },
  )
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        visibilityCallback = callback
      }

      observe(): void {}

      disconnect(): void {
        observers.visibilityDisconnect()
      }
    },
  )
})

afterEach(() => {
  catalogue.forcedType = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  observers.resizeDisconnect.mockReset()
  observers.visibilityDisconnect.mockReset()
})

test('reduced motion renders one static frame and never starts a loop', () => {
  const controller = start(true)
  setVisible(true)

  expect(requestAnimationFrame).not.toHaveBeenCalled()
  expect(currentRenderer().renders).toBe(1)
  expect(partObjects(currentRenderer().lastScene)).toHaveLength(30)
  controller.dispose()
})

test('disposing stops the loop, disconnects observers and frees GPU resources', () => {
  const controller = start(false)
  const disposeGeometry = vi.spyOn(BufferGeometry.prototype, 'dispose')
  expect(requestAnimationFrame).toHaveBeenCalledTimes(1)

  controller.dispose()
  runFrames(5)

  expect(cancelAnimationFrame).toHaveBeenCalled()
  expect(observers.resizeDisconnect).toHaveBeenCalledTimes(1)
  expect(observers.visibilityDisconnect).toHaveBeenCalledTimes(1)
  expect(disposeGeometry.mock.calls.length).toBeGreaterThan(30)
  expect(currentRenderer().disposed).toBe(true)
  expect(currentRenderer().renders).toBe(1)
})

test('the loop pauses while the masthead is off-screen and resumes when it returns', () => {
  const controller = start(false)
  runFrames(3)
  const rendersBeforePause = currentRenderer().renders

  setVisible(false)
  runFrames(5)

  expect(currentRenderer().renders).toBe(rendersBeforePause)
  expect(frames).toHaveLength(0)

  setVisible(true)
  runFrames(3)

  expect(currentRenderer().renders).toBe(rendersBeforePause + 3)
  controller.dispose()
})

test('parts leaving the masthead are replaced while the count stays steady', () => {
  const controller = start(false)
  const initial = new Set(partObjects(currentRenderer().lastScene).map((child) => child.uuid))

  // About 90 simulated seconds: every starting part crosses the masthead.
  runFrames(1800)
  const children = partObjects(currentRenderer().lastScene)
  const survivors = children.filter((child) => initial.has(child.uuid))

  expect(children).toHaveLength(30)
  expect(survivors.length).toBeLessThan(30)
  controller.dispose()
})

test('stirring with the pointer keeps every part position finite', () => {
  const controller = start(false)

  for (let move = 0; move < 60; move++) {
    controller.setPointer(200 + move * 15, 40 + (move % 5) * 10)
    runFrames(2)
  }

  controller.setPointer(-500, -500)
  runFrames(10)
  const positions = partObjects(currentRenderer().lastScene).map((child) => child.position)

  expect(positions).toHaveLength(30)
  positions.forEach((position) => {
    expect(Number.isFinite(position.x + position.y + position.z)).toBe(true)
  })
  controller.dispose()
})

test('a theme change re-tints fog and parts without rebuilding them, re-rendering the still frame', () => {
  const controller = start(true)
  const scene = currentRenderer().lastScene!
  const partsBefore = [...scene.children]
  const fog = scene.fog as Fog

  expect(fog.color.getHex()).toBe(FINISHES.light.ground)

  controller.setTheme('dark')

  expect(fog.color.getHex()).toBe(FINISHES.dark.ground)
  expect(scene.children).toEqual(partsBefore)
  expect(currentRenderer().renders).toBe(2)
  controller.dispose()
})

test('a round trip through the dark theme restores every colour, lit LEDs included', () => {
  const controller = start(true)
  const scene = currentRenderer().lastScene!

  const colours = () => {
    const found: number[] = []
    scene.traverse((object) => {
      const material = (object as { material?: { color?: { getHex: () => number } } }).material
      if (material?.color) {
        found.push(material.color.getHex())
      }
    })
    return found
  }

  const before = colours()

  controller.setTheme('dark')
  expect(colours()).not.toEqual(before)
  controller.setTheme('light')

  expect(colours()).toEqual(before)
  controller.dispose()
})

test('starts in the requested theme', () => {
  const controller = createElectronicsCurrent(document.createElement('canvas'), {
    reducedMotion: true,
    theme: 'dark',
    random: seededRandom(7),
  })
  const fog = currentRenderer().lastScene!.fog as Fog

  expect(fog.color.getHex()).toBe(FINISHES.dark.ground)
  controller?.dispose()
})

test('loose ends join the scene with their dispensers, follow them and leave with them', () => {
  catalogue.forcedType = 'solderWick'
  const controller = start(false)
  const scene = currentRenderer().lastScene
  const layer = scene?.getObjectByName(HANGING_LAYER_NAME)
  const initial = new Set(layer?.children.map((child) => child.uuid))
  const ribbonDisposals = (layer?.children ?? []).map((child) =>
    vi.spyOn((child as Mesh).geometry, 'dispose'),
  )

  expect(layer?.children).toHaveLength(60)

  runFrames(1800)
  const positions = layer?.children.flatMap((child) =>
    Array.from((child as Mesh).geometry.getAttribute('position').array),
  )
  const survivors = layer?.children.filter((child) => initial.has(child.uuid)) ?? []

  expect(layer?.children).toHaveLength(60)
  expect(survivors.length).toBeLessThan(60)
  expect(positions?.every(Number.isFinite)).toBe(true)

  // Each ribbon starts on its dispenser's rim as rendered, so loose ends never trail a frame.
  const ribbonStarts = (layer?.children ?? [])
    .filter((child) => (child as Mesh).isMesh)
    .map((child) => {
      const edge = (child as Mesh).geometry.getAttribute('position')
      const left = new Vector3().fromBufferAttribute(edge, 0)

      return left.add(new Vector3().fromBufferAttribute(edge, 1)).multiplyScalar(0.5)
    })
  partObjects(scene).forEach((object) => {
    object.updateWorldMatrix(true, true)
    const rim = object.children[0].localToWorld(WICK_ANCHOR.clone())
    const nearest = Math.min(...ribbonStarts.map((start) => start.distanceTo(rim)))

    expect(nearest).toBeLessThan(1e-4)
  })

  ribbonDisposals.push(
    ...(layer?.children ?? []).map((child) => vi.spyOn((child as Mesh).geometry, 'dispose')),
  )
  controller.dispose()

  // Every loose end, recycled or still in place at the end, released its own geometry.
  expect(layer?.children).toHaveLength(0)
  expect(ribbonDisposals.length).toBeGreaterThan(60)
  ribbonDisposals.forEach((dispose) => expect(dispose).toHaveBeenCalledTimes(1))
})

test('the reduced-motion still frame hangs each loose end straight down from its rim', () => {
  catalogue.forcedType = 'solderWick'
  const controller = start(true)
  const scene = currentRenderer().lastScene
  const ribbons = (scene?.getObjectByName(HANGING_LAYER_NAME)?.children ?? [])
    .filter((child) => (child as Mesh).isMesh)
    .map((child) => (child as Mesh).geometry.getAttribute('position'))

  function midpoint(positions: (typeof ribbons)[number], index: number): Vector3 {
    const left = new Vector3().fromBufferAttribute(positions, index * 2)

    return left.add(new Vector3().fromBufferAttribute(positions, index * 2 + 1)).multiplyScalar(0.5)
  }

  expect(ribbons).toHaveLength(30)
  partObjects(scene).forEach((object) => {
    object.updateWorldMatrix(true, true)
    const rim = object.children[0].localToWorld(WICK_ANCHOR.clone())
    const ribbon = ribbons.find((positions) => midpoint(positions, 0).distanceTo(rim) < 1e-4)

    if (!ribbon) {
      throw new Error('every dispenser should have a loose end on its rim')
    }

    const end = midpoint(ribbon, 11)
    expect(end.x).toBeCloseTo(rim.x, 4)
    expect(end.z).toBeCloseTo(rim.z, 4)
    expect(end.y).toBeLessThan(rim.y)
  })
  controller.dispose()
})

test('a recycled dispenser enters already posed, so its loose end does not whip', () => {
  catalogue.forcedType = 'solderWick'
  const controller = start(false)
  const scene = currentRenderer().lastScene
  const layer = scene?.getObjectByName(HANGING_LAYER_NAME)
  const seen = new Set(layer?.children.map((child) => child.uuid))
  let checked = 0

  for (let frame = 0; frame < 1800 && checked < 5; frame++) {
    const fresh = (layer?.children ?? []).filter(
      (child) => (child as Mesh).isMesh && !seen.has(child.uuid),
    )
    layer?.children.forEach((child) => seen.add(child.uuid))
    runFrames(1)

    fresh.forEach((child) => {
      const positions = (child as Mesh).geometry.getAttribute('position')
      const start = new Vector3().fromBufferAttribute(positions, 0)
      start.add(new Vector3().fromBufferAttribute(positions, 1)).multiplyScalar(0.5)
      const end = new Vector3().fromBufferAttribute(positions, 22)
      end.add(new Vector3().fromBufferAttribute(positions, 23)).multiplyScalar(0.5)

      // One frame after entering, the end still hangs almost straight below the rim.
      expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeLessThan(0.3)
      checked += 1
    })
  }

  expect(checked).toBeGreaterThan(0)
  controller.dispose()
})

test('the pointer reaches a loose end through the scene', () => {
  // The isometric camera's screen axes, matching the scene's camera.
  const right = new Vector3(1, 0, -1).normalize()
  const up = new Vector3(-1, 2, -1).normalize()

  function ribbonEnds(): Vector3[] {
    const layer = currentRenderer().lastScene?.getObjectByName(HANGING_LAYER_NAME)

    return (layer?.children ?? [])
      .filter((child) => (child as Mesh).isMesh)
      .map((child) => {
        const positions = (child as Mesh).geometry.getAttribute('position')
        const end = new Vector3().fromBufferAttribute(positions, 22)

        return end.add(new Vector3().fromBufferAttribute(positions, 23)).multiplyScalar(0.5)
      })
  }

  function run(pointerAt: { x: number; y: number } | null): Vector3[] {
    catalogue.forcedType = 'solderWick'
    const controller = start(false)
    runFrames(10)

    if (pointerAt) {
      for (let frame = 0; frame < 20; frame++) {
        controller.setPointer(pointerAt.x, pointerAt.y)
        runFrames(1)
      }
    } else {
      runFrames(20)
    }

    const ends = ribbonEnds()
    controller.dispose()

    return ends
  }

  const before = (() => {
    catalogue.forcedType = 'solderWick'
    const controller = start(false)
    runFrames(10)
    const ends = ribbonEnds()
    controller.dispose()

    return ends
  })()
  // Hold the pointer 20 px left of a loose end that is on screen.
  const target = before.findIndex((end) => {
    const y = 60 - end.dot(up) / 0.17
    const x = end.dot(right) / 0.17 + 640

    return x > 40 && x < 1240 && y > 10 && y < 110
  })
  expect(target).toBeGreaterThanOrEqual(0)
  const end = before[target]
  const pointerAt = { x: end.dot(right) / 0.17 + 620, y: 60 - end.dot(up) / 0.17 }

  const untouched = run(null)
  const stirred = run(pointerAt)

  expect(stirred.flatMap((point) => point.toArray()).every(Number.isFinite)).toBe(true)
  expect(stirred[target].dot(right) - untouched[target].dot(right)).toBeGreaterThan(0.05)
})

/** A canvas reporting the given layout size, as jsdom lays nothing out. */
function sizedCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  setCanvasSize(canvas, width, height)

  return canvas
}

function setCanvasSize(canvas: HTMLCanvasElement, width: number, height: number): void {
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: height })
}

function startField(canvas: HTMLCanvasElement, reducedMotion = true) {
  const controller = createElectronicsCurrent(canvas, {
    reducedMotion,
    layout: 'field',
    random: seededRandom(7),
  })

  if (!controller) {
    throw new Error('expected a controller with the fake renderer')
  }

  return controller
}

/** Each part's position on screen, in CSS pixels from the canvas centre. */
function screenOffsets(scene: Scene | null): { x: number; y: number }[] {
  const right = new Vector3(1, 0, -1).normalize()
  const up = new Vector3(-1, 2, -1).normalize()

  return partObjects(scene).map((object) => ({
    x: object.position.dot(right) / 0.17,
    y: object.position.dot(up) / 0.17,
  }))
}

test.each([
  [1440, 900, 25],
  [390, 844, 6],
  [3840, 2160, 40],
])('a %d × %d field holds parts by area (%d)', (width, height, expected) => {
  const controller = startField(sizedCanvas(width, height))

  expect(partObjects(currentRenderer().lastScene)).toHaveLength(expected)
  controller.dispose()
})

test('a field spreads its parts over its whole height and keeps them inside it', () => {
  const controller = startField(sizedCanvas(1440, 900))
  const offsets = screenOffsets(currentRenderer().lastScene)

  expect(offsets.every((offset) => Math.abs(offset.y) <= 450)).toBe(true)
  expect(offsets.some((offset) => Math.abs(offset.y) > 225)).toBe(true)
  controller.dispose()
})

test('a height-only resize re-lays out a still field within its new bounds', () => {
  const canvas = sizedCanvas(1440, 900)
  const controller = startField(canvas)

  setCanvasSize(canvas, 1440, 450)
  resizeCallback?.()

  expect(partObjects(currentRenderer().lastScene)).toHaveLength(12)
  expect(
    screenOffsets(currentRenderer().lastScene).every((offset) => Math.abs(offset.y) <= 225),
  ).toBe(true)
  expect(requestAnimationFrame).not.toHaveBeenCalled()
  controller.dispose()
})

test('a field caps its pixel ratio; the band keeps the existing cap', () => {
  vi.stubGlobal('devicePixelRatio', 3)

  const field = startField(sizedCanvas(1440, 900))
  expect(currentRenderer().pixelRatio).toBe(1.5)
  field.dispose()

  const band = start(true)
  expect(currentRenderer().pixelRatio).toBe(2)
  band.dispose()
})

test('a running field keeps its parts inside a shorter window after a height-only resize', () => {
  const canvas = sizedCanvas(1440, 900)
  const controller = startField(canvas, false)
  runFrames(2)

  setCanvasSize(canvas, 1440, 450)
  resizeCallback?.()
  runFrames(1)

  expect(partObjects(currentRenderer().lastScene)).toHaveLength(12)
  expect(
    screenOffsets(currentRenderer().lastScene).every((offset) => Math.abs(offset.y) <= 225),
  ).toBe(true)
  controller.dispose()
})

function startPaused(canvas = document.createElement('canvas'), layout: 'band' | 'field' = 'band') {
  const controller = createElectronicsCurrent(canvas, {
    reducedMotion: false,
    paused: true,
    layout,
    random: seededRandom(7),
  })

  if (!controller) {
    throw new Error('expected a controller with the fake renderer')
  }

  return controller
}

test('a scene started with the animation off draws one frame and starts no loop', () => {
  const controller = startPaused()
  setVisible(true)

  expect(requestAnimationFrame).not.toHaveBeenCalled()
  expect(currentRenderer().renders).toBe(1)
  controller.dispose()
})

test('resuming continues the same parts from where they stopped', () => {
  const controller = startPaused()
  const parts = partObjects(currentRenderer().lastScene)

  controller.resume()
  runFrames(2)

  expect(currentRenderer().renders).toBe(3)
  expect(partObjects(currentRenderer().lastScene).slice(0, 5)).toEqual(parts.slice(0, 5))
  controller.dispose()
})

test('pausing stops the loop, and scrolling out of view and back does not restart it', () => {
  const controller = start(false)
  runFrames(2)

  controller.pause()
  const rendersWhenPaused = currentRenderer().renders
  runFrames(3)
  setVisible(false)
  setVisible(true)
  runFrames(3)

  expect(currentRenderer().renders).toBe(rendersWhenPaused)
  expect(frames).toHaveLength(0)

  controller.resume()
  runFrames(1)
  expect(currentRenderer().renders).toBe(rendersWhenPaused + 1)
  controller.dispose()
})

test('a scene out of view stays stopped when the animation is switched back on', () => {
  const controller = start(false)
  setVisible(false)
  controller.pause()
  controller.resume()
  const rendersWhileHidden = currentRenderer().renders
  runFrames(3)

  expect(currentRenderer().renders).toBe(rendersWhileHidden)

  setVisible(true)
  runFrames(1)
  expect(currentRenderer().renders).toBe(rendersWhileHidden + 1)
  controller.dispose()
})

test('a theme change while paused redraws the still frame', () => {
  const controller = startPaused()
  const renders = currentRenderer().renders

  controller.setTheme('dark')

  expect(currentRenderer().renders).toBe(renders + 1)
  expect(requestAnimationFrame).not.toHaveBeenCalled()
  controller.dispose()
})

test('resizing while paused keeps the same parts and redraws them at the new size', () => {
  const canvas = sizedCanvas(1440, 900)
  const controller = startPaused(canvas, 'field')
  const parts = partObjects(currentRenderer().lastScene)
  const renders = currentRenderer().renders

  setCanvasSize(canvas, 1440, 450)
  resizeCallback?.()

  expect(currentRenderer().renders).toBe(renders + 1)
  expect(partObjects(currentRenderer().lastScene)).toEqual(parts)
  expect(
    screenOffsets(currentRenderer().lastScene).every((offset) => Math.abs(offset.y) <= 225),
  ).toBe(true)
  expect(requestAnimationFrame).not.toHaveBeenCalled()

  controller.resume()
  runFrames(1)
  expect(currentRenderer().renders).toBe(renders + 2)
  controller.dispose()
})

test('reduced motion keeps the scene still even when the animation is switched on', () => {
  const controller = start(true)

  controller.resume()

  expect(requestAnimationFrame).not.toHaveBeenCalled()
  controller.dispose()
})

function hangingPositions(): number[] {
  const layer = currentRenderer().lastScene?.getObjectByName(HANGING_LAYER_NAME)

  return (layer?.children ?? []).flatMap((child) =>
    Array.from((child as Mesh).geometry.getAttribute('position').array),
  )
}

test('redraws while paused leave every loose end where it hung, even with the pointer moving', () => {
  catalogue.forcedType = 'solderWick'
  const canvas = sizedCanvas(1440, 120)
  const controller = createElectronicsCurrent(canvas, {
    reducedMotion: false,
    random: seededRandom(7),
  })!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 120))
  runFrames(30)
  controller.pause()
  const hung = hangingPositions()

  controller.setPointer(700, 60)
  controller.setPointer(720, 62)
  controller.setTheme('dark')
  controller.setTheme('light')

  expect(hangingPositions()).toEqual(hung)
  controller.dispose()
})

test('a disposed scene never starts again', () => {
  const controller = start(false)
  controller.pause()
  controller.dispose()
  const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length

  controller.resume()

  expect(vi.mocked(requestAnimationFrame).mock.calls.length).toBe(scheduled)
})

test('a scene started under reduced motion animates once the system allows it, and stills again', () => {
  const controller = start(true)
  expect(requestAnimationFrame).not.toHaveBeenCalled()

  const stillRenders = currentRenderer().renders
  controller.setReducedMotion(false)
  runFrames(2)
  const renders = currentRenderer().renders
  expect(renders).toBe(stillRenders + 2)

  // Stilling draws one still frame, then no loop frame follows.
  controller.setReducedMotion(true)
  runFrames(3)
  expect(currentRenderer().renders).toBe(renders + 1)
  controller.dispose()
})

test('a resize with the animation off keeps the parts even under reduced motion', () => {
  const canvas = sizedCanvas(1440, 900)
  const controller = createElectronicsCurrent(canvas, {
    reducedMotion: true,
    paused: true,
    layout: 'field',
    random: seededRandom(7),
  })!
  const parts = partObjects(currentRenderer().lastScene)

  setCanvasSize(canvas, 1440, 450)
  resizeCallback?.()

  expect(partObjects(currentRenderer().lastScene)).toEqual(parts)
  controller.setReducedMotion(false)
  controller.resume()
  runFrames(1)
  expect(partObjects(currentRenderer().lastScene).slice(0, 5)).toEqual(parts.slice(0, 5))
  controller.dispose()
})
