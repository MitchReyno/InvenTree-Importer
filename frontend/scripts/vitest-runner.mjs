// The Vitest runner for every frontend project. It restores stubbed globals,
// stubbed environment variables and spies when a test has finished all of its own teardown:
// after `afterEach`, fixture disposal, `onTestFinished` and the end of `aroundEach`, so cleanup
// still sees the test's stubs and no stub outlives its test. The placement guard's file verdict
// comes from the runner this extends; it acts only where the guard was turned on.
import { vi } from 'vitest'

import PlacementRunner from '../../tooling/test-placement/vitest-runner.mjs'

// Every property a stub or spy touches is put back as it was before the first touch. Vitest's
// own restoration replays each registry in turn, so overlapping stubs and spies on one property
// (a spy on a stubbed global, a getter spy and a setter spy) can leave a mock behind.
// TODO(#637): a spy on a frozen prototype's method, and `vi.stubEnv` while `process` is stubbed, are not put back.
const originals = new Map()

function remember(target, key) {
  if ((typeof target !== 'object' && typeof target !== 'function') || target === null) {
    return
  }
  const keys = originals.get(target) ?? new Map()
  originals.set(target, keys)
  // `0` and `'0'` name one property.
  const name = typeof key === 'symbol' ? key : String(key)
  if (!keys.has(name)) {
    keys.set(name, Object.getOwnPropertyDescriptor(target, name))
  }
}

// TODO(#636): a stub an `aroundEach` hook sets after its test skips outlives that test.
function putBack() {
  for (const [target, keys] of originals) {
    for (const [key, descriptor] of keys) {
      try {
        if (descriptor) {
          Object.defineProperty(target, key, descriptor)
        } else {
          delete target[key]
        }
      } catch {
        // A property Vitest could not replace either is unchanged.
      }
    }
  }
  originals.clear()
}

const stubGlobal = vi.stubGlobal.bind(vi)
vi.stubGlobal = (key, value) => {
  remember(globalThis, key)
  return stubGlobal(key, value)
}
const spyOn = vi.spyOn.bind(vi)
vi.spyOn = (target, key, ...rest) => {
  remember(target, key)
  return spyOn(target, key, ...rest)
}

// The globals a fake clock replaces, as they are before any test. A spy taken on a fake timer
// restores the fake one, even after `vi.useRealTimers()`, so once the clock is off these are
// put back.
const CLOCK_KEYS = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'Date',
  'performance',
]
const realClock = new Map(
  CLOCK_KEYS.filter((key) => key in globalThis).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
)

function putBackRealClock() {
  if (vi.isFakeTimers()) {
    return
  }
  for (const [key, descriptor] of realClock) {
    if (descriptor && globalThis[key] !== (descriptor.value ?? descriptor.get?.call(globalThis))) {
      try {
        Object.defineProperty(globalThis, key, descriptor)
      } catch {
        // A property that cannot be redefined was not replaced by a clock either.
      }
    }
  }
}

function restore() {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  putBack()
  putBackRealClock()
}

function concurrentTasks(tasks) {
  return tasks.flatMap((task) => [
    ...(task.concurrent ? [task.name] : []),
    ...concurrentTasks(task.tasks ?? []),
  ])
}

export default class FrontendRunner extends PlacementRunner {
  // Before `aroundEach` sets anything up, so a stub it installs lasts through the test and its
  // teardown. (Vitest's own restore options act after `aroundEach` has entered.)
  onBeforeRunTask(test) {
    restore()
    return super.onBeforeRunTask?.(test)
  }

  // Cases in a file must run one at a time, or one case's restoration would undo another's stubs.
  // Checked on what Vitest collected, so every way of asking for concurrency is caught.
  onCollected(files) {
    super.onCollected(files)
    for (const file of files) {
      const names = concurrentTasks(file.tasks)
      if (names.length > 0) {
        file.result ??= {}
        file.result.state = 'fail'
        const error = new Error(`concurrent tests are not allowed here: ${names.join(', ')}`)
        file.result.errors = [...(file.result.errors ?? []), error]
      }
    }
  }

  onAfterRunTask(test) {
    super.onAfterRunTask(test)
    restore()
  }

  // A test skipped while it runs (`context.skip()`) never reaches `onAfterRunTask`; this runs
  // after its `afterEach`, fixtures and `onTestFinished`, before the end of `aroundEach`.
  onAfterRetryTask(test, options) {
    super.onAfterRetryTask?.(test, options)
    if (test.result?.pending || test.result?.state === 'skip') {
      restore()
    }
  }
}
