// The Vitest runner for every frontend project but `scripts`. It restores stubbed globals,
// stubbed environment variables and spies when a test has finished all of its own teardown:
// after `afterEach`, fixture disposal, `onTestFinished` and the end of `aroundEach`, so cleanup
// still sees the test's stubs and no stub outlives its test. The placement guard's file verdict
// comes from the runner this extends; it acts only where the guard was turned on.
import { vi } from 'vitest'

import PlacementRunner from '../../tooling/test-placement/vitest-runner.mjs'

export default class FrontendRunner extends PlacementRunner {
  onAfterRunTask(test) {
    super.onAfterRunTask(test)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
}
