import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { DRIFT_ORDER_MS, DRIFT_SKIP_MS, driftMemory, driftQueryLooks } from './drift-memory.ts'
import { manualClock } from '#test/support/clocks.ts'

describe('drift memory', () => {
  const A = '00000000-0000-4000-8000-00000000000a'
  const B = '00000000-0000-4000-8000-00000000000b'
  const S = '00000000-0000-4000-8000-0000000000f1'
  const T = '00000000-0000-4000-8000-0000000000f2'

  test('a look skips the lot until its skip expires, then only orders it, then is dropped', () => {
    const time = manualClock(1_000)
    const memory = driftMemory(time.clock)
    assert.deepEqual(memory.current(), [])
    memory.record([{ lotId: A, streamId: S, head: '7', lookedAt: '2026-12-14 05:00:00.123456+00' }])
    assert.deepEqual(memory.current(), [
      { lot_id: A, stream_id: S, head: '7', looked_at: '2026-12-14 05:00:00.123456+00' },
    ])
    time.advance(DRIFT_SKIP_MS - 1)
    assert.strictEqual(memory.current()[0]?.head, '7')
    time.advance(1)
    assert.deepEqual(memory.current(), [
      { lot_id: A, stream_id: S, head: null, looked_at: '2026-12-14 05:00:00.123456+00' },
    ])
    time.advance(DRIFT_ORDER_MS - DRIFT_SKIP_MS - 1)
    assert.strictEqual(memory.current().length, 1)
    time.advance(1)
    assert.deepEqual(memory.current(), [])
  })

  test('a later look replaces the earlier one and restarts its expiry', () => {
    const time = manualClock()
    const memory = driftMemory(time.clock)
    memory.record([
      { lotId: A, streamId: S, head: '7', lookedAt: 't1' },
      { lotId: B, streamId: S, head: '7', lookedAt: 't1' },
    ])
    time.advance(DRIFT_SKIP_MS / 2)
    memory.record([{ lotId: A, streamId: S, head: '9', lookedAt: 't2' }])
    time.advance(DRIFT_SKIP_MS / 2)
    // B's skip has expired, so it only orders; A's second look still skips.
    assert.deepEqual(memory.current(), [
      { lot_id: A, stream_id: S, head: '9', looked_at: 't2' },
      { lot_id: B, stream_id: S, head: null, looked_at: 't1' },
    ])
  })

  test('the query skips a lot only while its own stream is still at the head it was looked at', () => {
    const looks = [
      { lot_id: A, stream_id: S, head: '7', looked_at: 't1' },
      { lot_id: B, stream_id: T, head: '7', looked_at: 't1' },
    ]
    const skips = (heads: Map<string, string>) =>
      (JSON.parse(driftQueryLooks(looks, heads)) as { skip: boolean }[]).map((look) => look.skip)
    assert.deepEqual(
      skips(
        new Map([
          [S, '7'],
          [T, '7'],
        ]),
      ),
      [true, true],
    )
    assert.deepEqual(
      skips(
        new Map([
          [S, '7'],
          [T, '8'],
        ]),
      ),
      [true, false],
    )
    // A stream that has gone, or a look whose skip expired, never skips.
    assert.deepEqual(skips(new Map()), [false, false])
    assert.deepEqual(
      JSON.parse(
        driftQueryLooks(
          [{ lot_id: A, stream_id: S, head: null, looked_at: 't1' }],
          new Map([[S, '7']]),
        ),
      ),
      [{ lot_id: A, skip: false, looked_at: 't1' }],
    )
  })
})
