// Vitest runner for the unit, unit-dom and policy projects. It gives the placement guard's file
// verdict after everything Vitest runs for the file: hooks, `beforeAll` cleanups, file-scoped
// fixture teardown and `aroundAll`. A file that recorded a violation fails, whatever caught it.
import { TestRunner } from 'vitest'

import { deactivate, fileViolations } from './guard.mjs'

export default class PlacementRunner extends TestRunner {
  async onAfterRunSuite(suite) {
    if (suite.file === suite) {
      try {
        const violations = fileViolations()
        if (violations.length > 0) {
          suite.result ??= {}
          suite.result.state = 'fail'
          suite.result.errors = [...(suite.result.errors ?? []), new Error(violations.join('\n'))]
        }
      } finally {
        deactivate()
      }
    }
    await super.onAfterRunSuite(suite)
  }
}
