// Vitest setup file for the unit, unit-dom and policy projects: runs the placement guard
// (guard.mjs) for the file. A test that recorded a violation fails, even when the code under
// test caught the guard's error, and so does the file: its check runs last, after the file's own
// hooks and cleanups, and neither `test.fails` nor a retry can clear what it reads.
import { afterEach, beforeAll, expect } from 'vitest'

import { activate, deactivate, fileViolations, takeViolations } from './guard.mjs'

// Setup files run before the test file is imported, so import-time effects are guarded too.
activate(expect.getState().testPath)

afterEach(() => {
  const violations = takeViolations()
  if (violations.length > 0) {
    throw new Error(violations.join('\n'))
  }
})

// Registered before the file's hooks, so this cleanup runs after all of them.
beforeAll(() => () => {
  try {
    const violations = fileViolations()
    if (violations.length > 0) {
      throw new Error(violations.join('\n'))
    }
  } finally {
    deactivate()
  }
})
