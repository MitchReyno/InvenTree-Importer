// Vitest runner for the unit, unit-dom and policy projects. It gives the placement guard's file
// verdict after everything Vitest runs for the file: hooks, `beforeAll` cleanups, file-scoped
// fixture teardown and `aroundAll`. A file that recorded a violation fails, whatever caught it.
// Worker-scoped fixtures tear down after the runner's last hook, so the static check rejects them
// in guarded files.
import { TestRunner } from 'vitest'

import { deactivate, fileViolations } from './guard.mjs'

function failFile(file, violations) {
  file.result ??= {}
  file.result.state = 'fail'
  file.result.errors = [...(file.result.errors ?? []), new Error(violations.join('\n'))]
}

export default class PlacementRunner extends TestRunner {
  // A file whose collection recorded a violation fails even when every test is then skipped,
  // since Vitest runs no suite hooks for a skipped file.
  onCollected(files) {
    const violations = fileViolations()
    if (violations.length > 0) {
      for (const file of files) {
        failFile(file, violations)
      }
    }
  }

  async onAfterRunSuite(suite) {
    if (suite.file === suite) {
      try {
        const violations = fileViolations()
        if (violations.length > 0) {
          failFile(suite, violations)
        }
      } finally {
        deactivate()
      }
    }
    await super.onAfterRunSuite(suite)
  }
}
