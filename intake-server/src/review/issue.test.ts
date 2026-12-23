import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { issue } from './issue.ts'

describe('issue', () => {
  test('names its lot and run, or that it is about neither', () => {
    const whole = issue('effects_capacity', 'Choose fewer lots.')
    const lot = issue('stock_tags_limit', 'Too many tags.', testId('a', 1), testId('a', 2))

    for (const value of [whole, lot]) {
      validate('ManualIssue', value)
    }
    assert.deepEqual([whole.lot_id, whole.run_id], [null, null])
    assert.deepEqual([lot.lot_id, lot.run_id], [testId('a', 1), testId('a', 2)])
  })
})
