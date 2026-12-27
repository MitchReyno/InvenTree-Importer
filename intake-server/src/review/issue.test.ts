import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { issue, quotedLabel } from './issue.ts'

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

  test('quotes a file’s label whole, or cut to 80 characters', () => {
    assert.strictEqual(quotedLabel('é'.repeat(80)), 'é'.repeat(80))
    assert.strictEqual(quotedLabel('📷'.repeat(81)), `${'📷'.repeat(79)}…`)
  })
})
