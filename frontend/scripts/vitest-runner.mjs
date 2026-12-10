// The Vitest runner for every frontend project. It restores stubbed globals,
// stubbed environment variables and spies when a test has finished all of its own teardown:
// after `afterEach`, fixture disposal, `onTestFinished` and the end of `aroundEach`, so cleanup
// still sees the test's stubs and no stub outlives its test. The placement guard's file verdict
// comes from the runner this extends; it acts only where the guard was turned on.
import { vi } from 'vitest'

import PlacementRunner from '../../tooling/test-placement/vitest-runner.mjs'

// A global's own property as it was before its first stub or spy. Bulk cleanup alone can leave
// a stub in place: a spy taken on a stubbed global restores the stub after the unstub.
const originalGlobals = new Map()

function rememberGlobal(target, key) {
  if ((target === globalThis || target === globalThis.window) && !originalGlobals.has(key)) {
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  }
}

const stubGlobal = vi.stubGlobal.bind(vi)
vi.stubGlobal = (key, value) => {
  rememberGlobal(globalThis, key)
  return stubGlobal(key, value)
}
const spyOn = vi.spyOn.bind(vi)
vi.spyOn = (target, key, ...rest) => {
  rememberGlobal(target, key)
  return spyOn(target, key, ...rest)
}

function restore() {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) {
      Object.defineProperty(globalThis, key, descriptor)
    } else {
      delete globalThis[key]
    }
  }
  originalGlobals.clear()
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
