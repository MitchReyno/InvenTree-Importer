// Vitest setup file for the unit, unit-dom and policy projects: turns the placement guard
// (guard.mjs) on for the file and fails a test that recorded a violation, even when the code
// under test caught the guard's error. The file's own verdict comes from vitest-runner.mjs, after
// all of its teardown.
import { afterEach, expect } from 'vitest'

import { activate, takeViolations } from './guard.mjs'

// Setup files run before the test file is imported, so import-time effects are guarded too.
activate(expect.getState().testPath)

afterEach(() => {
  const violations = takeViolations()
  if (violations.length > 0) {
    throw new Error(violations.join('\n'))
  }
})
