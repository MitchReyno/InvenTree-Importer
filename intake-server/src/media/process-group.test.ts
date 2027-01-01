import { assert, describe, expect, test } from 'vitest'
import { checkedProcessGroup } from '#test/support/process-group.ts'

describe('process group helpers', () => {
  test('refuse group IDs that would signal the test runner or every process', () => {
    for (const group of [undefined, 0, 1, -5, 1.5, Number.NaN]) {
      expect(() => checkedProcessGroup(group)).toThrow(
        expect.objectContaining({ message: 'process_group_required' }),
      )
    }
    assert.strictEqual(checkedProcessGroup(4242), 4242)
  })
})
