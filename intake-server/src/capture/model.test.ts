import { assert, describe, test } from 'vitest'
import { CaptureError, fail } from './model.ts'

function refusal(run: () => never) {
  try {
    run()
  } catch (error) {
    return error
  }
}

describe('model', () => {
  test('a refusal is a 422 with its code unless told otherwise', () => {
    const plain = refusal(() => fail('invalid_reference'))
    const named = refusal(() => fail('stock_field_changed', 409, ['quantity']))

    assert.instanceOf(plain, CaptureError)
    assert.instanceOf(named, CaptureError)
    assert.deepEqual(
      [plain, named].map(({ code, message, statusCode, fields }) => [
        code,
        message,
        statusCode,
        fields,
      ]),
      [
        ['invalid_reference', 'invalid_reference', 422, undefined],
        ['stock_field_changed', 'stock_field_changed', 409, ['quantity']],
      ],
    )
  })
})
