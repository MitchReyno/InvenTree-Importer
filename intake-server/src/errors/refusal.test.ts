import { assert, describe, test } from 'vitest'
import { IntakeError } from './intake-error.ts'
import { Refusal } from './refusal.ts'

describe('refusal', () => {
  test('it is one of our errors, with its status and its code as the message', () => {
    const refusal = new Refusal(409, 'source_reserved')

    assert.isTrue(refusal instanceof IntakeError)
    assert.strictEqual(refusal.statusCode, 409)
    assert.strictEqual(refusal.code, 'source_reserved')
    assert.strictEqual(refusal.message, 'source_reserved')
    assert.deepEqual(refusal.details, {})
    assert.notProperty(refusal, 'cause')
  })

  test('it keeps its details, cause and context', () => {
    const cause = new Error('disk')
    const refusal = new Refusal(422, 'invalid_answer', {
      cause,
      context: { batch_id: 'b-1' },
      details: { step_id: 'step' },
    })

    assert.strictEqual(refusal.cause, cause)
    assert.deepEqual(refusal.context, { batch_id: 'b-1' })
    assert.deepEqual(refusal.details, { step_id: 'step' })
  })
})
