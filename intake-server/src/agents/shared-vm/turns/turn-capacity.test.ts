import { assert, describe, test } from 'vitest'
import { reportedMemory, vmTurnCapacity } from './turn-capacity.ts'

const MIB = 1024 * 1024

describe('turn-capacity', () => {
  test('a VM holds as many tool turns as fit beside its always-on services, at least one', () => {
    // What a Lima VM's kernel reports for 2, 4 and 8 GiB.
    assert.strictEqual(vmTurnCapacity(1878 * MIB), 1)
    assert.strictEqual(vmTurnCapacity(3930 * MIB), 3)
    assert.strictEqual(vmTurnCapacity(7990 * MIB), 7)
    assert.strictEqual(vmTurnCapacity(512 * MIB), 1)
    assert.strictEqual(vmTurnCapacity(undefined), 1)
  })

  test('only a plausible memory report is believed', () => {
    assert.strictEqual(reportedMemory(4096 * MIB), 4096 * MIB)
    for (const value of [undefined, '4294967296', 1.5, -1, 1024, 2 ** 60, Number.NaN]) {
      assert.strictEqual(reportedMemory(value), undefined, String(value))
    }
  })
})
