import { assert, describe, test } from 'vitest'
import { MediaInputUnavailableError } from './input-errors.ts'

describe('input-errors', () => {
  test('media still preparing can be tried again; too much of it cannot', () => {
    const shown = (['not_ready', 'capacity'] as const).map((reason) => {
      const error = new MediaInputUnavailableError(reason)
      return [error.reason, error.code, error.statusCode]
    })

    assert.deepEqual(shown, [
      ['not_ready', 'media_not_ready', 409],
      ['capacity', 'media_input_capacity', 422],
    ])
  })
})
