import { systemClock } from '#/time/clock.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { recordingLog } from '#/events/log.ts'
import { exitAfterDrainDeadline } from './drain-deadline.ts'

describe('web drain deadline', () => {
  test('a drain still running at its deadline is logged and the process exits 1', async () => {
    const log = recordingLog({ clock: systemClock })
    const exits: number[] = []
    exitAfterDrainDeadline(log, 5, (code) => exits.push(code))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(exits, [1])
    assert.deepEqual(
      log.records.map((record) => [record.event, record.deadline_ms]),
      [['web_drain_timed_out', 5]],
    )
  })

  test('the deadline does not itself keep the process alive', () => {
    const timer = exitAfterDrainDeadline(
      recordingLog({ clock: systemClock }),
      60_000,
      () => undefined,
    )
    assert.equal(timer.hasRef(), false)
    clearTimeout(timer)
  })
})
