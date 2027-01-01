import { assert, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { launchFields, newGuestLaunch, newSampleId, startedBy, timingEvent } from './turn-timing.ts'

describe('turn-timing', () => {
  test('an event is logged at the monotonic time, to a tenth of a millisecond', (t) => {
    useClock(t, manualClock(1234.5678).clock)
    const logs = captureLogs(t)

    timingEvent('vm_guest_go', { launch_id: 'launch', route: 'claude:tools' })

    assert.deepInclude(logs.records[0], {
      event: 'vm_guest_go',
      at_ms: 1234.6,
      launch_id: 'launch',
      route: 'claude:tools',
    })
  })

  test("a launch's fields name the turn that asked, and a probe has none", () => {
    const sampleId = newSampleId()
    const turn = newGuestLaunch('127.0.0.1:1', { kind: 'turn', sampleId })
    const probe = newGuestLaunch('127.0.0.1:2', { kind: 'probe' })

    assert.deepEqual(launchFields(turn), {
      launch_id: turn.launchId,
      peer: '127.0.0.1:1',
      asked_by: 'turn',
      sample_id: sampleId,
    })
    assert.deepEqual(launchFields(probe), {
      launch_id: probe.launchId,
      peer: '127.0.0.1:2',
      asked_by: 'probe',
    })
    assert.notStrictEqual(turn.launchId, probe.launchId)
  })

  test('a turn is told who started its guest', () => {
    const turn = newGuestLaunch('peer', { kind: 'turn', sampleId: 'mine' })

    assert.strictEqual(startedBy(turn, 'mine'), 'this_attempt')
    assert.strictEqual(startedBy(turn, 'another'), 'another_attempt')
    assert.strictEqual(startedBy(newGuestLaunch('peer', { kind: 'probe' }), 'mine'), 'probe')
    assert.strictEqual(startedBy(undefined, 'mine'), 'older_relay')
  })
})
