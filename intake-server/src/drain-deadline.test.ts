import { useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { discardLog } from '#/events/log.ts'
import { captureLogs } from '#test/support/logs.ts'
import { exitAfterDrainDeadline } from './drain-deadline.ts'

useSystemClock()

describe('web drain deadline', () => {
  test('a drain still running at its deadline is logged and the process exits 1', async (t) => {
    const log = captureLogs(t)
    const exits: number[] = []
    exitAfterDrainDeadline(discardLog(), 5, (code) => exits.push(code))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(exits, [1])
    assert.deepEqual(
      log.records.map((record) => [record.event, record.deadline_ms]),
      [['web_drain_timed_out', 5]],
    )
  })

  test('the deadline does not itself keep the process alive', () => {
    const timer = exitAfterDrainDeadline(discardLog(), 60_000, () => undefined)
    assert.equal(timer.hasRef(), false)
    clearTimeout(timer)
  })
})
