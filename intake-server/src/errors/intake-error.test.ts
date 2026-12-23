import { assert, describe, test } from 'vitest'
import { IntakeError } from './intake-error.ts'

class Sample extends IntakeError {
  readonly code = 'sample'
}

describe('intake-error', () => {
  test('an error keeps its message, cause and context', () => {
    const cause = new Error('socket')
    const error = new Sample('sample_failed', { cause, context: { batch_id: 'b1', tries: 2 } })

    assert.instanceOf(error, Error)
    assert.strictEqual(error.message, 'sample_failed')
    assert.strictEqual(error.cause, cause)
    assert.deepEqual(error.context, { batch_id: 'b1', tries: 2 })
    assert.strictEqual(error.code, 'sample')
  })

  test('without options there is no context and no cause property', () => {
    const error = new Sample()

    assert.strictEqual(error.message, '')
    assert.isUndefined(error.context)
    assert.isFalse(Object.hasOwn(error, 'cause'))
  })
})
