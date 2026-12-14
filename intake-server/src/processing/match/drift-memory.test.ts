import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DRIFT_ORDER_MS, DRIFT_SKIP_MS, driftMemory } from './drift-memory.ts'
import { manualClock } from '#test/support/clocks.ts'

describe('drift memory', () => {
  const A = '00000000-0000-4000-8000-00000000000a'
  const B = '00000000-0000-4000-8000-00000000000b'

  test('a look skips the lot until its skip expires, then only orders it, then is dropped', () => {
    const time = manualClock(1_000)
    const memory = driftMemory(time.clock)
    assert.equal(memory.current(), '[]')
    memory.record([{ lotId: A, head: '7', lookedAt: '2026-12-14 05:00:00.123456+00' }])
    assert.deepEqual(JSON.parse(memory.current()), [
      { lot_id: A, head: '7', looked_at: '2026-12-14 05:00:00.123456+00' },
    ])
    time.advance(DRIFT_SKIP_MS - 1)
    assert.equal(JSON.parse(memory.current())[0].head, '7')
    time.advance(1)
    assert.deepEqual(JSON.parse(memory.current()), [
      { lot_id: A, head: null, looked_at: '2026-12-14 05:00:00.123456+00' },
    ])
    time.advance(DRIFT_ORDER_MS - DRIFT_SKIP_MS - 1)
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
    // B's skip has expired, so it only orders; A's second look still skips.
    assert.deepEqual(JSON.parse(memory.current()), [
      { lot_id: A, head: '9', looked_at: 't2' },
      { lot_id: B, head: null, looked_at: 't1' },
    ])
  })
})
