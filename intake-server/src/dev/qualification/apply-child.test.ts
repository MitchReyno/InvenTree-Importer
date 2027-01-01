import { assert, describe, test } from 'vitest'
import { applyChild } from './apply-child.ts'

describe('apply-child', () => {
  const RUNNER = 700

  const program = '/node --import tsx /repo/intake-server/src/execution/worker-main.ts'

  test('only the runner’s own apply child is ever stopped', () => {
    const listed = [
      `  701 1 ${program}`,
      `  702 ${RUNNER} /node /repo/intake-server/src/review/runner/runner-main.ts`,
      `  703 ${RUNNER} ${program}`,
    ].join('\n')
    assert.strictEqual(applyChild(listed, RUNNER), 703)
    assert.isUndefined(applyChild(listed, 999))
    assert.isUndefined(applyChild('', RUNNER))
  })
})
