// The Vitest runner for every frontend project but `scripts`. It restores stubbed globals,
// stubbed environment variables and spies when a test has finished all of its own teardown:
// after `afterEach`, fixture disposal, `onTestFinished` and the end of `aroundEach`, so cleanup
// still sees the test's stubs and no stub outlives its test. The placement guard's file verdict
// comes from the runner this extends; it acts only where the guard was turned on.
import { vi } from 'vitest'

import PlacementRunner from '../../tooling/test-placement/vitest-runner.mjs'

function restore() {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
}

export default class FrontendRunner extends PlacementRunner {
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
