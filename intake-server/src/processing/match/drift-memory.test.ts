import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DRIFT_SKIP_MS, driftMemory } from './drift-memory.ts'
import { manualClock } from '#test/support/clocks.ts'

describe('drift memory', () => {
  const A = '00000000-0000-4000-8000-00000000000a'
  const B = '00000000-0000-4000-8000-00000000000b'

  test('a look is passed to the query until it expires, then dropped', () => {
    const time = manualClock(1_000)
    const memory = driftMemory(time.clock)
    assert.equal(memory.current(), '[]')
    memory.record([{ lotId: A, head: '7', lookedAt: '2026-12-14 05:00:00.123456+00' }])
    assert.deepEqual(JSON.parse(memory.current()), [
      { lot_id: A, head: '7', looked_at: '2026-12-14 05:00:00.123456+00' },
    ])
    time.advance(DRIFT_SKIP_MS - 1)
    assert.equal(JSON.parse(memory.current()).length, 1)
    time.advance(1)
    assert.equal(memory.current(), '[]')
  })

  test('a later look replaces the earlier one and restarts its expiry', () => {
    const time = manualClock()
    const memory = driftMemory(time.clock)
    memory.record([
      { lotId: A, head: '7', lookedAt: 't1' },
      { lotId: B, head: '7', lookedAt: 't1' },
    ])
    time.advance(DRIFT_SKIP_MS / 2)
    memory.record([{ lotId: A, head: '9', lookedAt: 't2' }])
    time.advance(DRIFT_SKIP_MS / 2)
    // B's look has expired; A's second look has not.
    assert.deepEqual(JSON.parse(memory.current()), [{ lot_id: A, head: '9', looked_at: 't2' }])
  })
})
