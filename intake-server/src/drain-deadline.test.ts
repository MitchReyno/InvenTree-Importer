import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { captureLogs } from '#test/support/logs.ts'
import { exitAfterDrainDeadline } from './drain-deadline.ts'

useSystemClock()

describe('web drain deadline', () => {
  test('a drain still running at its deadline is logged and the process exits 1', async (t) => {
    const log = captureLogs(t)
    const exits: number[] = []
    exitAfterDrainDeadline(5, (code) => exits.push(code))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(exits, [1])
    assert.deepEqual(
      log.records.map((record) => [record.event, record.deadline_ms]),
      [['web_drain_timed_out', 5]],
    )
  })

  test('the deadline does not itself keep the process alive', () => {
    const timer = exitAfterDrainDeadline(60_000, () => undefined)
    assert.strictEqual(timer.hasRef(), false)
    clearTimeout(timer)
  })
})
