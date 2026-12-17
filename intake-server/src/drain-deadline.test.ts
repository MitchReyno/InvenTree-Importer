import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { captureLogs } from '#test/support/logs.ts'
import { exitAfterDrainDeadline } from './drain-deadline.ts'

useSystemClock()

describe('web drain deadline', () => {
  test('a drain still running at its deadline is logged and the process exits 1', (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const log = captureLogs(t)
    const exits: number[] = []
    exitAfterDrainDeadline(5, (code) => exits.push(code))
    manual.advance(4)
    assert.deepEqual(exits, [])
    manual.advance(1)
    assert.deepEqual(exits, [1])
    assert.deepEqual(
      log.records.map((record) => [record.event, record.deadline_ms]),
      [['web_drain_timed_out', 5]],
    )
  })

  test('the deadline does not itself keep the process alive', (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const cancel = exitAfterDrainDeadline(60_000, () => undefined)
    assert.deepEqual(
      manual.pendingTimers().map((timer) => timer.unref),
      [true],
    )
    cancel()
    assert.deepEqual(manual.pendingTimers(), [])
  })
})
