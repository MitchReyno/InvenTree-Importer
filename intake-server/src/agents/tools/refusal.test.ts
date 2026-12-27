import { assert, describe, test } from 'vitest'
import { IntakeError } from '#/errors/intake-error.ts'
import { refuse, ToolRefusal } from './refusal.ts'

describe('tool refusals', () => {
  const issue = { path: '/lot_id', rule: 'known', reason: 'Unknown lot.' }

  test('a refusal carries the code the agent acts on, as the intake’s own error', () => {
    let refused: unknown
    try {
      refuse('validation_failed', 'No such lot.')
    } catch (error) {
      refused = error
    }
    assert.isTrue(refused instanceof ToolRefusal && refused instanceof IntakeError)
    const { code, message } = refused as ToolRefusal
    assert.deepEqual({ code, message }, { code: 'validation_failed', message: 'No such lot.' })
    assert.isUndefined((refused as ToolRefusal).listIssues())
  })

  test('issues given as a function are listed only when asked for', () => {
    let listed = 0
    const refusal = new ToolRefusal('validation_failed', 'Refused.', () => {
      listed += 1

      return [issue]
    })
    assert.strictEqual(listed, 0)
    assert.deepEqual(refusal.listIssues(), [issue])
    assert.strictEqual(listed, 1)
  })

  test('issues already known are listed as given', () => {
    const refusal = new ToolRefusal('validation_failed', 'Refused.', [issue])
    assert.deepEqual(refusal.listIssues(), [issue])
  })
})
