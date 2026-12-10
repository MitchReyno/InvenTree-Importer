// Vitest setup file for the unit, unit-dom and policy projects: runs the placement guard
// (guard.mjs) for the file, and fails the test, then the file, that recorded a violation even
// when the code under test caught the guard's error.
import { afterAll, afterEach, expect } from 'vitest'

import { activate, deactivate, takeViolations } from './guard.mjs'

function failOnViolations() {
  const violations = takeViolations()
  if (violations.length > 0) {
    throw new Error(violations.join('\n'))
  }
}

// Setup files run before the test file is imported, so import-time effects are guarded too.
activate(expect.getState().testPath)

afterEach(failOnViolations)

afterAll(() => {
  try {
    failOnViolations()
  } finally {
    deactivate()
  }
})
