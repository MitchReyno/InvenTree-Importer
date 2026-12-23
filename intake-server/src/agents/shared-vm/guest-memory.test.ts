import { assert, describe, test } from 'vitest'
import { guestMemoryBytes, memTotalBytes } from './guest-memory.ts'

describe('guest-memory', () => {
  test('the guest reads MemTotal from /proc/meminfo', () => {
    const meminfo = 'MemTotal:        4024620 kB\nMemFree:          34000 kB\n'
    assert.strictEqual(memTotalBytes(meminfo), 4024620 * 1024)
    assert.strictEqual(memTotalBytes('MemFree: 1 kB\n'), undefined)
    assert.strictEqual(memTotalBytes('MemTotal: lots kB\n'), undefined)
  })

  test('memory that cannot be read is unknown', async () => {
    assert.isUndefined(await guestMemoryBytes('/nonexistent/meminfo'))
  })
})
